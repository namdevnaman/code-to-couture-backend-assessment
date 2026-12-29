import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '../../src/orders/order.types.js';
import {
  buildTestApp,
  cancelOrderRequest,
  createOrder,
  getOrderRequest,
  patchOrderRequest,
  setupTestDatabase,
  sleep,
  truncateAll,
} from './helpers.js';

let pool: Pool;
let app: FastifyInstance;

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

/**
 * Holds a row lock on the order in a separate session while concurrent
 * requests pile up behind it, then releases the lock so they truly race.
 */
async function withOrderLockHeld<T>(orderId: string, racingRequests: () => Promise<T>): Promise<T> {
  const blocker: PoolClient = await pool.connect();
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const pending = racingRequests();
    await sleep(75);
    await blocker.query('ROLLBACK');
    return await pending;
  } finally {
    await blocker.query('ROLLBACK').catch(() => undefined);
    blocker.release();
  }
}

describe('concurrent order mutations', () => {
  it('lets exactly one of two simultaneous pending → paid patches win', async () => {
    const orderId = (await createOrder(app)).id as string;

    const responses = await withOrderLockHeld(orderId, () =>
      Promise.all([
        patchOrderRequest(app, orderId, { status: 'paid' }),
        patchOrderRequest(app, orderId, { status: 'paid' }),
      ]),
    );

    const statuses = responses.map((response) => response.statusCode).sort();
    expect(statuses).toEqual([200, 409]);
    const winner = responses.find((response) => response.statusCode === 200);
    const loser = responses.find((response) => response.statusCode === 409);
    expect((winner?.json() as Order).status).toBe('paid');
    expect(loser?.json()).toMatchObject({
      error: { code: 'INVALID_ORDER_TRANSITION', message: 'Only a pending order can move to paid.' },
    });

    const final = (await getOrderRequest(app, orderId)).json() as Order;
    expect(final.status).toBe('paid');
    expect(final.updatedAt).toBe((winner?.json() as Order).updatedAt);
  });

  it('returns the identical saved order for simultaneous cancels', async () => {
    const orderId = (await createOrder(app)).id as string;

    const responses = await withOrderLockHeld(orderId, () =>
      Promise.all(Array.from({ length: 5 }, () => cancelOrderRequest(app, orderId))),
    );

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200, 200, 200, 200]);
    const bodies = responses.map((response) => response.json() as Order);
    for (const body of bodies) {
      expect(body.status).toBe('cancelled');
      expect(body.updatedAt).toBe(bodies[0]?.updatedAt);
      expect(body).toEqual(bodies[0]);
    }
    expect(responses.every((response) => response.body === responses[0]?.body)).toBe(true);
  });

  it('serializes a cancel racing a payment request into a valid serial outcome', async () => {
    const orderId = (await createOrder(app)).id as string;

    const [cancel, pay] = await withOrderLockHeld(orderId, async () => {
      const cancelPromise = cancelOrderRequest(app, orderId);
      const payPromise = patchOrderRequest(app, orderId, { status: 'paid' });
      return Promise.all([cancelPromise, payPromise]);
    });

    expect(cancel.statusCode).toBe(200);
    expect((cancel.json() as Order).status).toBe('cancelled');
    // If payment acquired the lock first, pending → paid succeeds and the cancel then
    // cancels the paid order. If cancel went first, payment is rejected with 409.
    expect([200, 409]).toContain(pay.statusCode);
    if (pay.statusCode === 409) {
      expect(pay.json()).toMatchObject({
        error: { code: 'INVALID_ORDER_TRANSITION', message: 'A cancelled order cannot change status.' },
      });
    } else {
      expect((pay.json() as Order).status).toBe('paid');
      expect(Date.parse((pay.json() as Order).updatedAt)).toBeLessThanOrEqual(
        Date.parse((cancel.json() as Order).updatedAt),
      );
    }

    const final = (await getOrderRequest(app, orderId)).json() as Order;
    expect(final.status).toBe('cancelled');
    const items = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM order_items WHERE order_id = $1',
      [orderId],
    );
    expect(items.rows[0]?.count).toBe(2);
  });
});
