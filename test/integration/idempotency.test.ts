import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '../../src/orders/order.types.js';
import {
  CUSTOMER_ID,
  PRODUCT_A,
  PRODUCT_B,
  buildTestApp,
  createOrder,
  createOrderRequest,
  defaultCreateBody,
  getOrderRequest,
  installFailureTrigger,
  patchOrderRequest,
  removeFailureTrigger,
  setupTestDatabase,
  truncateAll,
  writeHeaders,
} from './helpers.js';

let pool: Pool;
let app: FastifyInstance;

async function count(table: 'orders' | 'order_items' | 'idempotency_keys'): Promise<number> {
  const result = await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
  return result.rows[0]?.count ?? 0;
}

function withKey(key: string): Record<string, string> {
  return writeHeaders({ 'idempotency-key': key });
}

beforeAll(async () => {
  pool = await setupTestDatabase();
  app = await buildTestApp(pool);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
});

afterEach(async () => {
  await removeFailureTrigger(pool);
});

describe('idempotent order creation', () => {
  it('replays the original 201 response, body, and Location for the same key and payload', async () => {
    const first = await createOrderRequest(app, { headers: withKey('create-order-001') });
    expect(first.statusCode).toBe(201);
    expect(first.headers.location).toBe(`/v1/orders/${(first.json() as Order).id}`);

    const second = await createOrderRequest(app, { headers: withKey('create-order-001') });
    expect(second.statusCode).toBe(201);
    expect(second.headers.location).toBe(first.headers.location);
    expect(second.body).toBe(first.body);

    expect(await count('orders')).toBe(1);
    expect(await count('order_items')).toBe(2);
    expect(await count('idempotency_keys')).toBe(1);

    const stored = await pool.query<{ request_digest: string; order_id: string; response_status: number }>(
      'SELECT request_digest, order_id, response_status FROM idempotency_keys WHERE idempotency_key = $1',
      ['create-order-001'],
    );
    expect(stored.rows[0]?.request_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.rows[0]?.order_id).toBe((first.json() as Order).id);
    expect(stored.rows[0]?.response_status).toBe(201);
  });

  it('returns the original creation snapshot even after the order has been modified', async () => {
    const first = await createOrderRequest(app, { headers: withKey('snapshot-key') });
    const original = first.json() as Order;

    const paid = await patchOrderRequest(app, original.id, { status: 'paid' });
    expect(paid.statusCode).toBe(200);
    expect((paid.json() as Order).status).toBe('paid');

    const replay = await createOrderRequest(app, { headers: withKey('snapshot-key') });
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(original);
    expect((replay.json() as Order).status).toBe('pending');
    expect(replay.headers.location).toBe(`/v1/orders/${original.id}`);

    const current = (await getOrderRequest(app, original.id)).json() as Order;
    expect(current.status).toBe('paid');
    expect(await count('orders')).toBe(1);
  });

  it('returns 409 IDEMPOTENCY_KEY_REUSED when the same key is sent with a different payload', async () => {
    const first = await createOrderRequest(app, { headers: withKey('reused-key') });
    expect(first.statusCode).toBe(201);

    const differentPayload = defaultCreateBody({
      lineItems: [{ productId: PRODUCT_A, quantity: 3, unitPriceMinor: 199_900 }],
    });
    const second = await createOrderRequest(app, { body: differentPayload, headers: withKey('reused-key') });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({
      error: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'This idempotency key was used with a different order.' },
    });
    expect((second.json() as { error: { requestId: string } }).error.requestId).toBe(second.headers['x-request-id']);

    // Also rejected for other payload differences.
    const differentCustomer = await createOrderRequest(app, {
      body: defaultCreateBody({ customerId: '11111111-1111-4111-8111-111111111111' }),
      headers: withKey('reused-key'),
    });
    expect(differentCustomer.statusCode).toBe(409);

    const reorderedLines = await createOrderRequest(app, {
      body: defaultCreateBody({ lineItems: [...defaultCreateBody().lineItems].reverse() }),
      headers: withKey('reused-key'),
    });
    expect(reorderedLines.statusCode).toBe(409);

    expect(await count('orders')).toBe(1);
    expect(await count('idempotency_keys')).toBe(1);
    expect(first.statusCode).toBe(201);
  });

  it('treats UUID case differences as the same payload', async () => {
    const first = await createOrderRequest(app, { headers: withKey('case-key') });
    expect(first.statusCode).toBe(201);
    const uppercaseBody = {
      customerId: CUSTOMER_ID.toUpperCase(),
      currency: 'INR',
      lineItems: defaultCreateBody().lineItems.map((item) => ({
        ...item,
        productId: item.productId.toUpperCase(),
      })),
    };
    const replay = await createOrderRequest(app, { body: uppercaseBody, headers: withKey('case-key') });
    expect(replay.statusCode).toBe(201);
    expect(replay.body).toBe(first.body);
    expect(await count('orders')).toBe(1);
  });

  it('creates a new order for the same payload under a different key, and without a key', async () => {
    const a = await createOrder(app, { headers: withKey('key-a') });
    const b = await createOrder(app, { headers: withKey('key-b') });
    const c = await createOrder(app, {});
    const d = await createOrder(app, {});

    expect(new Set([a.id, b.id, c.id, d.id]).size).toBe(4);
    expect(await count('orders')).toBe(4);
    expect(await count('idempotency_keys')).toBe(2);
  });

  it('scopes keys to the configured client identifier', async () => {
    const first = await createOrderRequest(app, { headers: withKey('shared-key') });
    expect(first.statusCode).toBe(201);

    const otherClientApp = await buildTestApp(pool, { idempotencyClientId: 'another-client' });
    try {
      const other = await createOrderRequest(otherClientApp, { headers: withKey('shared-key') });
      expect(other.statusCode).toBe(201);
      expect((other.json() as Order).id).not.toBe((first.json() as Order).id);
    } finally {
      await otherClientApp.close();
    }
    expect(await count('orders')).toBe(2);
    expect(await count('idempotency_keys')).toBe(2);
  });

  it('does not store a key when the create request fails validation', async () => {
    const invalid = await createOrderRequest(app, {
      body: { customerId: CUSTOMER_ID, currency: 'INR', lineItems: [] },
      headers: withKey('invalid-body-key'),
    });
    expect(invalid.statusCode).toBe(400);
    expect(await count('idempotency_keys')).toBe(0);

    const valid = await createOrderRequest(app, { headers: withKey('invalid-body-key') });
    expect(valid.statusCode).toBe(201);
  });

  it('serializes concurrent requests with the same key and payload into one order', async () => {
    const body = defaultCreateBody();
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => createOrderRequest(app, { body, headers: withKey('concurrent-same-key') })),
    );
    expect(responses.map((response) => response.statusCode)).toEqual(Array(8).fill(201));
    const bodies = responses.map((response) => response.json() as Order);
    const ids = new Set(bodies.map((order) => order.id));
    expect(ids.size).toBe(1);
    // Every response is the same snapshot.
    for (const response of responses) expect(response.body).toBe(responses[0]?.body);
    for (const response of responses) {
      expect(response.headers.location).toBe(`/v1/orders/${bodies[0]?.id}`);
    }
    expect(await count('orders')).toBe(1);
    expect(await count('order_items')).toBe(2);
    expect(await count('idempotency_keys')).toBe(1);
  });

  it('lets exactly one of two concurrent same-key requests with different payloads win', async () => {
    const bodyA = defaultCreateBody();
    const bodyB = defaultCreateBody({
      lineItems: [{ productId: PRODUCT_B, quantity: 5, unitPriceMinor: 1_000 }],
    });
    const responses = await Promise.all([
      createOrderRequest(app, { body: bodyA, headers: withKey('concurrent-different') }),
      createOrderRequest(app, { body: bodyB, headers: withKey('concurrent-different') }),
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
    const conflict = responses.find((response) => response.statusCode === 409);
    expect((conflict?.json() as { error: { code: string } }).error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await count('orders')).toBe(1);
    expect(await count('idempotency_keys')).toBe(1);
  });

  it('rolls back the reservation when creation fails and allows a retry with the same key', async () => {
    const body = defaultCreateBody({
      lineItems: [{ productId: PRODUCT_A, quantity: 777, unitPriceMinor: 1_000 }],
    });
    await installFailureTrigger(pool, 777);

    const failed = await createOrderRequest(app, { body, headers: withKey('retry-after-failure') });
    expect(failed.statusCode).toBe(500);
    expect((failed.json() as { error: { code: string } }).error.code).toBe('INTERNAL_ERROR');
    expect(await count('orders')).toBe(0);
    expect(await count('order_items')).toBe(0);
    expect(await count('idempotency_keys')).toBe(0);

    await removeFailureTrigger(pool);
    const retried = await createOrderRequest(app, { body, headers: withKey('retry-after-failure') });
    expect(retried.statusCode).toBe(201);
    const order = retried.json() as Order;
    expect(order.totalMinor).toBe(777_000);
    expect(order.status).toBe('pending');

    const replay = await createOrderRequest(app, { body, headers: withKey('retry-after-failure') });
    expect(replay.statusCode).toBe(201);
    expect(replay.body).toBe(retried.body);
    expect(await count('orders')).toBe(1);
    expect(await count('idempotency_keys')).toBe(1);
  });
});
