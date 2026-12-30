import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order, OrderStatus } from '../../src/orders/order.types.js';
import {
  CUSTOMER_ID,
  MISSING_ORDER_ID,
  OTHER_CUSTOMER_ID,
  PRODUCT_A,
  PRODUCT_B,
  TEST_API_KEY,
  TOTAL_FOR_DEFAULT_BODY,
  buildTestApp,
  cancelOrderRequest,
  createOrder,
  createOrderRequest,
  defaultCreateBody,
  expectIsoTimestamp,
  expectUuid,
  getOrderRequest,
  installFailureTrigger,
  jsonHeaders,
  patchOrderRequest,
  removeFailureTrigger,
  setupTestDatabase,
  sleep,
  testPool,
  truncateAll,
  writeHeaders,
} from './helpers.js';

let pool: Pool;
let app: FastifyInstance;

async function countRows(table: 'orders' | 'order_items' | 'idempotency_keys'): Promise<number> {
  const result = await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
  return result.rows[0]?.count ?? 0;
}

function expectErrorEnvelope(
  body: unknown,
  expected: { code: string; message?: string | RegExp; requestId?: string },
): void {
  expect(body).toHaveProperty('error');
  const envelope = body as { error: Record<string, unknown> };
  expect(Object.keys(envelope.error).sort()).toEqual(['code', 'message', 'requestId']);
  expect(envelope.error.code).toBe(expected.code);
  expect(typeof envelope.error.message).toBe('string');
  expect(envelope.error.requestId).toMatch(/^req-/);
  if (expected.message !== undefined) {
    if (typeof expected.message === 'string') expect(envelope.error.message).toBe(expected.message);
    else expect(envelope.error.message).toMatch(expected.message);
  }
  if (expected.requestId !== undefined) expect(envelope.error.requestId).toBe(expected.requestId);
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

describe('health and routing', () => {
  it('reports liveness without touching the database', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('reports readiness when PostgreSQL responds', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('returns 503 SERVICE_UNAVAILABLE when the readiness check fails', async () => {
    const brokenPool = {
      query: () => Promise.reject(new Error('connection refused')),
    } as unknown as Pool;
    const brokenApp = await buildTestApp(brokenPool, {}, false);
    try {
      const live = await brokenApp.inject({ method: 'GET', url: '/health/live' });
      expect(live.statusCode).toBe(200);

      const ready = await brokenApp.inject({ method: 'GET', url: '/health/ready' });
      expect(ready.statusCode).toBe(503);
      const requestId = ready.headers['x-request-id'];
      expectErrorEnvelope(ready.json(), {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service is not ready.',
        requestId: requestId as string,
      });
    } finally {
      await brokenApp.close();
    }
  });

  it('returns the standard envelope for unknown routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/does-not-exist' });
    expect(response.statusCode).toBe(404);
    expectErrorEnvelope(response.json(), { code: 'ROUTE_NOT_FOUND' });
  });

  it('serves the OpenAPI document and Swagger UI', async () => {
    const spec = await app.inject({ method: 'GET', url: '/openapi.json' });
    expect(spec.statusCode).toBe(200);
    expect(spec.headers['content-type']).toContain('application/json');
    const document = spec.json() as { openapi: string; paths: Record<string, unknown> };
    expect(document.openapi).toBe('3.1.0');
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining([
        '/v1/orders',
        '/v1/orders/{orderId}',
        '/v1/orders/{orderId}/cancel',
        '/health/live',
        '/health/ready',
      ]),
    );
    const contract = spec.json();
    expect(contract.components.securitySchemes.WriteApiKey.name).toBe('X-API-Key');
    expect(contract.paths['/v1/orders'].post.security).toEqual([{ WriteApiKey: [] }]);
    expect(contract.paths['/v1/orders'].post.responses['401']).toBeDefined();

    const docs = await app.inject({ method: 'GET', url: '/docs/' });
    expect(docs.statusCode).toBe(200);
    expect(docs.headers['content-type']).toContain('text/html');

    const landing = await app.inject({ method: 'GET', url: '/' });
    expect(landing.statusCode).toBe(200);
    expect(landing.headers['content-type']).toContain('text/html');
    expect(landing.body).toContain('<html');
  });

  it('accepts sandbox writes without a key and serves matching API docs', async () => {
    const demo = await buildTestApp(pool, { orderWriteApiKey: null });
    try {
      const create = await demo.inject({
        method: 'POST',
        url: '/v1/orders',
        payload: defaultCreateBody(),
      });
      expect(create.statusCode).toBe(201);

      const spec = (await demo.inject('/openapi.json')).json();
      expect(spec.components.securitySchemes).toBeUndefined();
      expect(spec.security).toEqual([]);
      expect(spec.paths['/v1/orders'].post.security).toBeUndefined();
      expect(spec.paths['/v1/orders'].post.responses['401']).toBeUndefined();
    } finally {
      await demo.close();
    }
  });

  it('echoes a valid client X-Request-Id and generates one otherwise', async () => {
    const supplied = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'client-trace-123' },
    });
    expect(supplied.headers['x-request-id']).toBe('client-trace-123');

    const generated = await app.inject({ method: 'GET', url: '/health/live' });
    expect(generated.headers['x-request-id']).toMatch(/^req-[0-9a-f-]{36}$/);

    const invalid = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'bad id with spaces' },
    });
    expect(invalid.headers['x-request-id']).toMatch(/^req-[0-9a-f-]{36}$/);
  });
});

describe('create and read orders', () => {
  it('creates a pending order with server-computed totals and Location header', async () => {
    const response = await createOrderRequest(app);
    expect(response.statusCode).toBe(201);

    const order = response.json() as Order;
    expectUuid(order.id);
    expect(order.customerId).toBe(CUSTOMER_ID);
    expect(order.currency).toBe('INR');
    expect(order.status).toBe('pending');
    expect(order.lineItems).toEqual([
      { productId: PRODUCT_A, quantity: 2, unitPriceMinor: 199_900, lineTotalMinor: 399_800 },
      { productId: PRODUCT_B, quantity: 1, unitPriceMinor: 49_900, lineTotalMinor: 49_900 },
    ]);
    expect(order.totalMinor).toBe(TOTAL_FOR_DEFAULT_BODY);
    expectIsoTimestamp(order.createdAt);
    expectIsoTimestamp(order.updatedAt);
    expect(order.createdAt).toBe(order.updatedAt);
    expect(Object.keys(order).sort()).toEqual(
      ['createdAt', 'currency', 'customerId', 'id', 'lineItems', 'status', 'totalMinor', 'updatedAt'].sort(),
    );
    expect(response.headers.location).toBe(`/v1/orders/${order.id}`);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['x-request-id']).toBeTruthy();

    // Persisted rows match the response, with positions preserving input order.
    const orderRow = await pool.query<{ total_minor: string; status: string; customer_id: string }>(
      'SELECT total_minor, status, customer_id FROM orders WHERE id = $1',
      [order.id],
    );
    expect(orderRow.rows).toEqual([{ total_minor: '449700', status: 'pending', customer_id: CUSTOMER_ID }]);
    const itemRows = await pool.query<{ position: number; product_id: string; quantity: number; unit_price_minor: string }>(
      'SELECT position, product_id, quantity, unit_price_minor FROM order_items WHERE order_id = $1 ORDER BY position',
      [order.id],
    );
    expect(itemRows.rows).toEqual([
      { position: 0, product_id: PRODUCT_A, quantity: 2, unit_price_minor: '199900' },
      { position: 1, product_id: PRODUCT_B, quantity: 1, unit_price_minor: '49900' },
    ]);
  });

  it('reads the created order back unchanged without requiring an API key', async () => {
    const created = await createOrder(app);
    const response = await getOrderRequest(app, created.id as string);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(created);
  });

  it('lowercases UUIDs and preserves duplicate products as separate lines', async () => {
    const body = {
      customerId: CUSTOMER_ID.toUpperCase(),
      currency: 'INR',
      lineItems: [
        { productId: PRODUCT_A.toUpperCase(), quantity: 1, unitPriceMinor: 10_000 },
        { productId: PRODUCT_B, quantity: 2, unitPriceMinor: 5_000 },
        { productId: PRODUCT_A, quantity: 3, unitPriceMinor: 2_500 },
      ],
    };
    const order = await createOrder(app, { body });
    expect(order.customerId).toBe(CUSTOMER_ID);
    expect(order.lineItems).toEqual([
      { productId: PRODUCT_A, quantity: 1, unitPriceMinor: 10_000, lineTotalMinor: 10_000 },
      { productId: PRODUCT_B, quantity: 2, unitPriceMinor: 5_000, lineTotalMinor: 10_000 },
      { productId: PRODUCT_A, quantity: 3, unitPriceMinor: 2_500, lineTotalMinor: 7_500 },
    ]);
    expect(order.totalMinor).toBe(27_500);
  });

  it('accepts the documented input boundaries (0 price, 50 lines, max quantity and price)', async () => {
    const free = await createOrder(app, {
      body: defaultCreateBody({ lineItems: [{ productId: PRODUCT_A, quantity: 1, unitPriceMinor: 0 }] }),
    });
    expect(free.totalMinor).toBe(0);

    const maxLines = Array.from({ length: 50 }, () => ({
      productId: PRODUCT_A,
      quantity: 1000,
      unitPriceMinor: 100_000_000,
    }));
    const maximum = await createOrder(app, { body: defaultCreateBody({ lineItems: maxLines }) });
    expect(maximum.totalMinor).toBe(5_000_000_000_000);
    expect((maximum.lineItems as Array<{ lineTotalMinor: number }>)[0]?.lineTotalMinor).toBe(100_000_000_000);

    const reread = await getOrderRequest(app, maximum.id as string);
    expect(reread.statusCode).toBe(200);
    expect(reread.json()).toEqual(maximum);
  });

  it('returns 404 ORDER_NOT_FOUND for a valid UUID that does not exist', async () => {
    const response = await getOrderRequest(app, MISSING_ORDER_ID);
    expect(response.statusCode).toBe(404);
    expectErrorEnvelope(response.json(), {
      code: 'ORDER_NOT_FOUND',
      message: 'This order does not exist.',
      requestId: response.headers['x-request-id'] as string,
    });
  });

  it('returns 400 VALIDATION_ERROR for a malformed order UUID', async () => {
    const response = await getOrderRequest(app, 'not-a-uuid');
    expect(response.statusCode).toBe(400);
    expectErrorEnvelope(response.json(), { code: 'VALIDATION_ERROR' });
  });

  it('returns 404 for a syntactically invalid UUID version if the router does not match it as an order', async () => {
    // A UUID-shaped string passes validation; only absence is checked here.
    const response = await getOrderRequest(app, '00000000-0000-4000-8000-000000000000');
    expect(response.statusCode).toBe(404);
  });
});

describe('write authentication', () => {
  it('requires X-API-Key for create, patch, and cancel', async () => {
    const orderId = (await createOrder(app)).id as string;

    const create = await createOrderRequest(app, { apiKey: null });
    expect(create.statusCode).toBe(401);
    expectErrorEnvelope(create.json(), {
      code: 'UNAUTHORIZED',
      message: 'A valid API key is required.',
      requestId: create.headers['x-request-id'] as string,
    });

    const patch = await patchOrderRequest(app, orderId, { status: 'paid' }, { apiKey: null });
    expect(patch.statusCode).toBe(401);
    expectErrorEnvelope(patch.json(), { code: 'UNAUTHORIZED' });

    const cancel = await cancelOrderRequest(app, orderId, { apiKey: null });
    expect(cancel.statusCode).toBe(401);
    expectErrorEnvelope(cancel.json(), { code: 'UNAUTHORIZED' });

    const wrongKey = await cancelOrderRequest(app, orderId, { apiKey: 'wrong-key-0123456789abcdef' });
    expect(wrongKey.statusCode).toBe(401);
    expectErrorEnvelope(wrongKey.json(), { code: 'UNAUTHORIZED' });

    // None of the rejected writes changed anything.
    const current = await getOrderRequest(app, orderId);
    expect((current.json() as Order).status).toBe('pending');
  });

  it('rejects invalid keys before revealing validation details', async () => {
    const response = await createOrderRequest(app, { body: { nope: true }, apiKey: null });
    expect(response.statusCode).toBe(401);
    expectErrorEnvelope(response.json(), { code: 'UNAUTHORIZED' });
    expect(await countRows('orders')).toBe(0);
  });
});

describe('input validation', () => {
  const invalidBodies: Array<[string, Record<string, unknown>]> = [
    ['missing customerId', { currency: 'INR', lineItems: defaultCreateBody().lineItems }],
    ['missing currency', { customerId: CUSTOMER_ID, lineItems: defaultCreateBody().lineItems }],
    ['missing lineItems', { customerId: CUSTOMER_ID, currency: 'INR' }],
    ['unknown top-level property', { ...defaultCreateBody(), note: 'please ignore me' }],
    ['currency other than INR', { ...defaultCreateBody(), currency: 'USD' }],
    ['invalid customerId', { ...defaultCreateBody(), customerId: 'not-a-uuid' }],
    ['empty lineItems', { ...defaultCreateBody(), lineItems: [] }],
    [
      'more than 50 line items',
      {
        ...defaultCreateBody(),
        lineItems: Array.from({ length: 51 }, () => ({ productId: PRODUCT_A, quantity: 1, unitPriceMinor: 1 })),
      },
    ],
    ['lineItems not an array', { ...defaultCreateBody(), lineItems: 'nope' }],
    [
      'unknown line-item property',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 1, unitPriceMinor: 1, discount: 5 }] },
    ],
    [
      'invalid productId',
      { ...defaultCreateBody(), lineItems: [{ productId: 'product-1', quantity: 1, unitPriceMinor: 1 }] },
    ],
    [
      'zero quantity',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 0, unitPriceMinor: 100 }] },
    ],
    [
      'quantity above 1000',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 1001, unitPriceMinor: 100 }] },
    ],
    [
      'fractional quantity',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 1.5, unitPriceMinor: 100 }] },
    ],
    [
      'numeric string quantity (no coercion)',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: '2', unitPriceMinor: 100 }] },
    ],
    [
      'boolean quantity',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: true, unitPriceMinor: 100 }] },
    ],
    [
      'null quantity',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: null, unitPriceMinor: 100 }] },
    ],
    [
      'numeric string unitPriceMinor (no coercion)',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 1, unitPriceMinor: '199900' }] },
    ],
    [
      'negative unitPriceMinor',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 1, unitPriceMinor: -1 }] },
    ],
    [
      'unitPriceMinor above 100000000',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 1, unitPriceMinor: 100_000_001 }] },
    ],
    [
      'fractional unitPriceMinor',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 1, unitPriceMinor: 99.5 }] },
    ],
    [
      'missing unitPriceMinor',
      { ...defaultCreateBody(), lineItems: [{ productId: PRODUCT_A, quantity: 1 }] },
    ],
  ];

  it.each(invalidBodies)('rejects %s with 400 VALIDATION_ERROR and writes nothing', async (_label, body) => {
    const response = await createOrderRequest(app, { body });
    expect(response.statusCode).toBe(400);
    expectErrorEnvelope(response.json(), { code: 'VALIDATION_ERROR' });
    expect(response.headers['x-request-id']).toBeTruthy();
    expect(await countRows('orders')).toBe(0);
    expect(await countRows('order_items')).toBe(0);
  });

  it('rejects malformed JSON', async () => {
    const response = await createOrderRequest(app, {
      body: '{"customerId":',
      headers: writeHeaders(),
    });
    expect(response.statusCode).toBe(400);
    expectErrorEnvelope(response.json(), { code: 'VALIDATION_ERROR', message: 'Request body must be valid JSON.' });
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded'])(
    'rejects unsupported content type %s with 415 UNSUPPORTED_MEDIA_TYPE',
    async (contentType) => {
      const response = await createOrderRequest(app, {
        body: JSON.stringify(defaultCreateBody()),
        headers: { 'x-api-key': TEST_API_KEY, 'content-type': contentType },
      });
      expect(response.statusCode).toBe(415);
      expectErrorEnvelope(response.json(), { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Use application/json.' });
    },
  );

  it('rejects a body above the 64 KiB limit with 413 PAYLOAD_TOO_LARGE', async () => {
    const oversized = JSON.stringify({ ...defaultCreateBody(), padding: 'x'.repeat(70_000) });
    const response = await createOrderRequest(app, { body: oversized, headers: writeHeaders() });
    expect(response.statusCode).toBe(413);
    expectErrorEnvelope(response.json(), { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' });
    expect(await countRows('orders')).toBe(0);
  });

  it('validates the optional Idempotency-Key header format', async () => {
    const body = defaultCreateBody();
    for (const bad of ['has space', 'bad!char', 'x'.repeat(129)]) {
      const response = await createOrderRequest(app, { body, headers: writeHeaders({ 'idempotency-key': bad }) });
      expect(response.statusCode).toBe(400);
      expectErrorEnvelope(response.json(), { code: 'VALIDATION_ERROR' });
    }
    expect(await countRows('orders')).toBe(0);

    const singleCharacter = await createOrderRequest(app, { body, headers: writeHeaders({ 'idempotency-key': 'k' }) });
    expect(singleCharacter.statusCode).toBe(201);
  });

  it('rejects invalid PATCH payloads', async () => {
    const orderId = (await createOrder(app)).id as string;
    const invalidPatches: Array<[string, unknown]> = [
      ['empty object', {}],
      ['mixed status and content', { status: 'paid', customerId: OTHER_CUSTOMER_ID }],
      ['status cancelled', { status: 'cancelled' }],
      ['status pending', { status: 'pending' }],
      ['unknown status', { status: 'refunded' }],
      ['unknown property', { note: 'nope' }],
      ['empty replacement lineItems', { lineItems: [] }],
      ['invalid customerId', { customerId: 'nope' }],
      ['lineItems null', { lineItems: null }],
    ];
    for (const [label, body] of invalidPatches) {
      const response = await patchOrderRequest(app, orderId, body);
      expect(response.statusCode, label).toBe(400);
      expectErrorEnvelope(response.json(), { code: 'VALIDATION_ERROR' });
    }
    const unchanged = (await getOrderRequest(app, orderId)).json() as Order;
    expect(unchanged.status).toBe('pending');
    expect(unchanged.updatedAt).toBe(unchanged.createdAt);
  });

  it('rejects invalid UUIDs in PATCH and cancel paths', async () => {
    const patch = await patchOrderRequest(app, 'not-a-uuid', { status: 'paid' });
    expect(patch.statusCode).toBe(400);
    expectErrorEnvelope(patch.json(), { code: 'VALIDATION_ERROR' });

    const cancel = await cancelOrderRequest(app, 'not-a-uuid');
    expect(cancel.statusCode).toBe(400);
    expectErrorEnvelope(cancel.json(), { code: 'VALIDATION_ERROR' });
  });
});

describe('updating orders', () => {
  it('marks a pending order as paid and then as shipped', async () => {
    const created = await createOrder(app);
    const orderId = created.id as string;
    await sleep(5);

    const paid = await patchOrderRequest(app, orderId, { status: 'paid' });
    expect(paid.statusCode).toBe(200);
    const paidOrder = paid.json() as Order;
    expect(paidOrder.status).toBe('paid');
    expect(paidOrder.totalMinor).toBe(TOTAL_FOR_DEFAULT_BODY);
    expect(paidOrder.lineItems).toEqual(created.lineItems);
    expect(paidOrder.createdAt).toBe(created.createdAt);
    expect(Date.parse(paidOrder.updatedAt)).toBeGreaterThan(Date.parse(created.updatedAt));

    await sleep(5);
    const shipped = await patchOrderRequest(app, orderId, { status: 'shipped' });
    expect(shipped.statusCode).toBe(200);
    const shippedOrder = shipped.json() as Order;
    expect(shippedOrder.status).toBe('shipped');
    expect(shippedOrder.createdAt).toBe(created.createdAt);
    expect(Date.parse(shippedOrder.updatedAt)).toBeGreaterThan(Date.parse(paidOrder.updatedAt));

    const reread = await getOrderRequest(app, orderId);
    expect(reread.json()).toEqual(shippedOrder);
  });

  it('edits customerId only on a pending order', async () => {
    const created = await createOrder(app);
    await sleep(5);
    const response = await patchOrderRequest(app, created.id as string, { customerId: OTHER_CUSTOMER_ID });
    expect(response.statusCode).toBe(200);
    const updated = response.json() as Order;
    expect(updated.customerId).toBe(OTHER_CUSTOMER_ID);
    expect(updated.lineItems).toEqual(created.lineItems);
    expect(updated.totalMinor).toBe(created.totalMinor);
    expect(updated.status).toBe('pending');
    expect(updated.createdAt).toBe(created.createdAt);
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(Date.parse(created.updatedAt));
  });

  it('replaces lineItems and recalculates totals while preserving order and duplicates', async () => {
    const created = await createOrder(app);
    const replacement = [
      { productId: PRODUCT_B, quantity: 4, unitPriceMinor: 12_500 },
      { productId: PRODUCT_B, quantity: 1, unitPriceMinor: 99_900 },
    ];
    const response = await patchOrderRequest(app, created.id as string, { lineItems: replacement });
    expect(response.statusCode).toBe(200);
    const updated = response.json() as Order;
    expect(updated.lineItems).toEqual([
      { productId: PRODUCT_B, quantity: 4, unitPriceMinor: 12_500, lineTotalMinor: 50_000 },
      { productId: PRODUCT_B, quantity: 1, unitPriceMinor: 99_900, lineTotalMinor: 99_900 },
    ]);
    expect(updated.totalMinor).toBe(149_900);
    expect(updated.customerId).toBe(CUSTOMER_ID);

    const itemRows = await pool.query<{ position: number; product_id: string; quantity: number }>(
      'SELECT position, product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY position',
      [created.id],
    );
    expect(itemRows.rows).toEqual([
      { position: 0, product_id: PRODUCT_B, quantity: 4 },
      { position: 1, product_id: PRODUCT_B, quantity: 1 },
    ]);
    const orderRow = await pool.query<{ total_minor: string }>('SELECT total_minor FROM orders WHERE id = $1', [
      created.id,
    ]);
    expect(orderRow.rows[0]?.total_minor).toBe('149900');

    const reread = await getOrderRequest(app, created.id as string);
    expect(reread.json()).toEqual(updated);
  });

  it('edits both customerId and lineItems in one PATCH', async () => {
    const created = await createOrder(app);
    const response = await patchOrderRequest(app, created.id as string, {
      customerId: OTHER_CUSTOMER_ID,
      lineItems: [{ productId: PRODUCT_A, quantity: 3, unitPriceMinor: 1_000 }],
    });
    expect(response.statusCode).toBe(200);
    const updated = response.json() as Order;
    expect(updated.customerId).toBe(OTHER_CUSTOMER_ID);
    expect(updated.totalMinor).toBe(3_000);
    expect(updated.lineItems).toEqual([
      { productId: PRODUCT_A, quantity: 3, unitPriceMinor: 1_000, lineTotalMinor: 3_000 },
    ]);
  });

  it('returns 404 for PATCH on a missing order', async () => {
    const response = await patchOrderRequest(app, MISSING_ORDER_ID, { status: 'paid' });
    expect(response.statusCode).toBe(404);
    expectErrorEnvelope(response.json(), { code: 'ORDER_NOT_FOUND' });
  });

  const transitionCases: Array<{
    label: string;
    start: OrderStatus;
    patch: Record<string, unknown>;
    message: string;
    expectedStatus: OrderStatus;
  }> = [
    {
      label: 'pending → shipped',
      start: 'pending',
      patch: { status: 'shipped' },
      message: 'Only a paid order can move to shipped.',
      expectedStatus: 'pending',
    },
    {
      label: 'paid → paid',
      start: 'paid',
      patch: { status: 'paid' },
      message: 'Only a pending order can move to paid.',
      expectedStatus: 'paid',
    },
    {
      label: 'paid content edit',
      start: 'paid',
      patch: { customerId: OTHER_CUSTOMER_ID },
      message: 'A paid order cannot be edited.',
      expectedStatus: 'paid',
    },
    {
      label: 'shipped → paid',
      start: 'shipped',
      patch: { status: 'paid' },
      message: 'A shipped order cannot change status.',
      expectedStatus: 'shipped',
    },
    {
      label: 'shipped → shipped',
      start: 'shipped',
      patch: { status: 'shipped' },
      message: 'A shipped order cannot change status.',
      expectedStatus: 'shipped',
    },
    {
      label: 'shipped content edit',
      start: 'shipped',
      patch: { lineItems: [{ productId: PRODUCT_A, quantity: 1, unitPriceMinor: 1 }] },
      message: 'A shipped order cannot be edited.',
      expectedStatus: 'shipped',
    },
    {
      label: 'cancelled → paid',
      start: 'cancelled',
      patch: { status: 'paid' },
      message: 'A cancelled order cannot change status.',
      expectedStatus: 'cancelled',
    },
    {
      label: 'cancelled content edit',
      start: 'cancelled',
      patch: { customerId: OTHER_CUSTOMER_ID },
      message: 'A cancelled order cannot be edited.',
      expectedStatus: 'cancelled',
    },
  ];

  it.each(transitionCases)('rejects $label with 409 INVALID_ORDER_TRANSITION', async (testCase) => {
    const orderId = (await createOrder(app)).id as string;
    if (testCase.start === 'paid' || testCase.start === 'shipped') {
      expect((await patchOrderRequest(app, orderId, { status: 'paid' })).statusCode).toBe(200);
    }
    if (testCase.start === 'shipped') {
      expect((await patchOrderRequest(app, orderId, { status: 'shipped' })).statusCode).toBe(200);
    }
    if (testCase.start === 'cancelled') {
      expect((await cancelOrderRequest(app, orderId)).statusCode).toBe(200);
    }
    const before = (await getOrderRequest(app, orderId)).json() as Order;

    const response = await patchOrderRequest(app, orderId, testCase.patch);
    expect(response.statusCode).toBe(409);
    expectErrorEnvelope(response.json(), {
      code: 'INVALID_ORDER_TRANSITION',
      message: testCase.message,
      requestId: response.headers['x-request-id'] as string,
    });

    const after = (await getOrderRequest(app, orderId)).json() as Order;
    expect(after).toEqual(before);
    expect(after.status).toBe(testCase.expectedStatus);
  });
});

describe('cancelling orders', () => {
  it('cancels a pending order and returns the saved order on repeated cancel', async () => {
    const created = await createOrder(app);
    const orderId = created.id as string;
    await sleep(5);

    const cancelled = await cancelOrderRequest(app, orderId);
    expect(cancelled.statusCode).toBe(200);
    const cancelledOrder = cancelled.json() as Order;
    expect(cancelledOrder.status).toBe('cancelled');
    expect(cancelledOrder.createdAt).toBe(created.createdAt);
    expect(cancelledOrder.totalMinor).toBe(created.totalMinor);
    expect(cancelledOrder.lineItems).toEqual(created.lineItems);
    expect(Date.parse(cancelledOrder.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));

    await sleep(10);
    const repeated = await cancelOrderRequest(app, orderId);
    expect(repeated.statusCode).toBe(200);
    // The replay is byte-for-byte the saved order, including the original updatedAt.
    expect(repeated.json()).toEqual(cancelledOrder);
    expect(repeated.body).toBe(cancelled.body);
  });

  it('allows cancelling a paid order under the demo policy', async () => {
    const orderId = (await createOrder(app)).id as string;
    expect((await patchOrderRequest(app, orderId, { status: 'paid' })).statusCode).toBe(200);

    const cancelled = await cancelOrderRequest(app, orderId);
    expect(cancelled.statusCode).toBe(200);
    expect((cancelled.json() as Order).status).toBe('cancelled');
  });

  it('refuses to cancel a shipped order and leaves it shipped', async () => {
    const orderId = (await createOrder(app)).id as string;
    expect((await patchOrderRequest(app, orderId, { status: 'paid' })).statusCode).toBe(200);
    expect((await patchOrderRequest(app, orderId, { status: 'shipped' })).statusCode).toBe(200);

    const response = await cancelOrderRequest(app, orderId);
    expect(response.statusCode).toBe(409);
    expectErrorEnvelope(response.json(), {
      code: 'INVALID_ORDER_TRANSITION',
      message: 'A shipped order cannot be cancelled.',
    });
    expect(((await getOrderRequest(app, orderId)).json() as Order).status).toBe('shipped');
  });

  it('returns 404 for cancelling a missing order', async () => {
    const response = await cancelOrderRequest(app, MISSING_ORDER_ID);
    expect(response.statusCode).toBe(404);
    expectErrorEnvelope(response.json(), { code: 'ORDER_NOT_FOUND' });
  });
});

describe('transactional integrity', () => {
  it('rolls back the order update, item deletion, and item insertion together when a replacement fails', async () => {
    const created = await createOrder(app);
    const orderId = created.id as string;

    await installFailureTrigger(pool, 777);
    const failed = await patchOrderRequest(app, orderId, {
      customerId: OTHER_CUSTOMER_ID,
      lineItems: [
        { productId: PRODUCT_A, quantity: 1, unitPriceMinor: 1_000 },
        { productId: PRODUCT_B, quantity: 777, unitPriceMinor: 1_000 },
      ],
    });
    expect(failed.statusCode).toBe(500);
    expectErrorEnvelope(failed.json(), {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred.',
      requestId: failed.headers['x-request-id'] as string,
    });
    // Internal failure details stay out of the response body.
    expect(failed.body).not.toContain('simulated');
    expect(failed.body).not.toContain('order_items');

    await removeFailureTrigger(pool);
    const after = (await getOrderRequest(app, orderId)).json() as Order;
    expect(after).toEqual(created);

    const items = await pool.query<{ position: number; quantity: number }>(
      'SELECT position, quantity FROM order_items WHERE order_id = $1 ORDER BY position',
      [orderId],
    );
    expect(items.rows).toEqual([
      { position: 0, quantity: 2 },
      { position: 1, quantity: 1 },
    ]);
  });

  it('keeps orders after a full app and pool restart, and migrations are idempotent', async () => {
    const created = await createOrder(app);
    const orderId = created.id as string;

    const poolA = testPool();
    const appA = await buildTestApp(poolA);
    try {
      const read = await getOrderRequest(appA, orderId);
      expect(read.statusCode).toBe(200);
      expect(read.json()).toEqual(created);
    } finally {
      await appA.close();
      await poolA.end();
    }

    const poolB = testPool();
    const appB = await buildTestApp(poolB);
    try {
      const updated = await patchOrderRequest(appB, orderId, { status: 'paid' });
      expect(updated.statusCode).toBe(200);
      expect((updated.json() as Order).status).toBe('paid');
    } finally {
      await appB.close();
      await poolB.end();
    }

    // Migrations ran again on both fresh pools; no pending migration should remain.
    const poolC = testPool();
    try {
      const { runMigrations } = await import('../../src/db/migrations.js');
      expect(await runMigrations(poolC)).toEqual([]);
    } finally {
      await poolC.end();
    }
  });
});
