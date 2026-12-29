import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  cancelOrderRequest,
  createOrderRequest,
  getOrderRequest,
  insertCancelledOrder,
  patchOrderRequest,
  setupTestDatabase,
  sleep,
  truncateAll,
} from './helpers.js';

let pool: Pool;
let app: FastifyInstance | null = null;

beforeAll(async () => {
  pool = await setupTestDatabase();
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
});

afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
});

describe('write rate limiting', () => {
  it('allows the configured number of writes, then returns 429 RATE_LIMITED with Retry-After while reads keep working', async () => {
    app = await buildTestApp(pool, { writeRateLimitMax: 3, writeRateLimitWindowSeconds: 1 });
    const orderId = randomUUID();
    await insertCancelledOrder(pool, orderId);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = await cancelOrderRequest(app, orderId);
      expect(response.statusCode, `attempt ${attempt}`).toBe(200);
      expect(response.headers['x-ratelimit-limit']).toBe('3');
    }

    const limited = await cancelOrderRequest(app, orderId);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many write requests.',
        requestId: limited.headers['x-request-id'],
      },
    });
    const retryAfter = Number(limited.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(2);
    expect(limited.headers['x-ratelimit-limit']).toBe('3');
    expect(limited.headers['x-ratelimit-remaining']).toBe('0');
    expect(Number.isInteger(Number(limited.headers['x-ratelimit-reset']))).toBe(true);

    // Further writes stay limited; reads are unaffected.
    const again = await cancelOrderRequest(app, orderId);
    expect(again.statusCode).toBe(429);
    const read = await getOrderRequest(app, orderId);
    expect(read.statusCode).toBe(200);
    const health = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(health.statusCode).toBe(200);

    // The window resets and the next write succeeds.
    await sleep(1_150);
    const afterReset = await cancelOrderRequest(app, orderId);
    expect(afterReset.statusCode).toBe(200);
  });

  it('runs before API-key authentication so unauthenticated writes are bounded too', async () => {
    app = await buildTestApp(pool, { writeRateLimitMax: 2, writeRateLimitWindowSeconds: 60 });
    const orderId = randomUUID();
    await insertCancelledOrder(pool, orderId);

    const noKey = await cancelOrderRequest(app, orderId, { apiKey: null });
    expect(noKey.statusCode).toBe(401);
    const wrongKey = await cancelOrderRequest(app, orderId, { apiKey: 'definitely-not-the-key-000000' });
    expect(wrongKey.statusCode).toBe(401);

    // Third write within the window is rejected by the limiter, even with a valid key.
    const limitedWithValidKey = await cancelOrderRequest(app, orderId);
    expect(limitedWithValidKey.statusCode).toBe(429);
    expect((limitedWithValidKey.json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(await app.inject({ method: 'GET', url: '/health/live' }).then((r) => r.statusCode)).toBe(200);
  });

  it('shares one counter across create, patch, and cancel', async () => {
    app = await buildTestApp(pool, { writeRateLimitMax: 3, writeRateLimitWindowSeconds: 60 });

    const create = await createOrderRequest(app);
    expect(create.statusCode).toBe(201);
    const orderId = (create.json() as { id: string }).id;
    const patch = await patchOrderRequest(app, orderId, { status: 'paid' });
    expect(patch.statusCode).toBe(200);
    const cancel = await cancelOrderRequest(app, orderId);
    expect(cancel.statusCode).toBe(200);

    const fourth = await cancelOrderRequest(app, orderId);
    expect(fourth.statusCode).toBe(429);
    expect(fourth.headers['x-ratelimit-remaining']).toBe('0');
  });

  it('ignores spoofed X-Forwarded-For headers when no proxy is trusted', async () => {
    app = await buildTestApp(pool, { writeRateLimitMax: 1, writeRateLimitWindowSeconds: 60, trustProxyHops: 0 });
    const orderId = randomUUID();
    await insertCancelledOrder(pool, orderId);

    const first = await cancelOrderRequest(app, orderId, { headers: { 'x-forwarded-for': '198.51.100.1' } });
    expect(first.statusCode).toBe(200);

    const spoofed = await cancelOrderRequest(app, orderId, { headers: { 'x-forwarded-for': '198.51.100.2' } });
    expect(spoofed.statusCode).toBe(429);
  });

  it('behind one trusted proxy hop, keys on the right-most forwarded address so left-most spoofing cannot bypass the limit', async () => {
    app = await buildTestApp(pool, { writeRateLimitMax: 2, writeRateLimitWindowSeconds: 60, trustProxyHops: 1 });
    const orderId = randomUUID();
    await insertCancelledOrder(pool, orderId);

    const first = await cancelOrderRequest(app, orderId, {
      headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.10' },
    });
    expect(first.statusCode).toBe(200);

    // Different spoofed left-most value, same real client (right-most hop added by the proxy).
    const second = await cancelOrderRequest(app, orderId, {
      headers: { 'x-forwarded-for': '198.51.100.2, 203.0.113.10' },
    });
    expect(second.statusCode).toBe(200);

    const third = await cancelOrderRequest(app, orderId, {
      headers: { 'x-forwarded-for': '198.51.100.3, 203.0.113.10' },
    });
    expect(third.statusCode).toBe(429);

    const singleEntry = await cancelOrderRequest(app, orderId, {
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    expect(singleEntry.statusCode).toBe(429);

    // A different real client gets its own bucket.
    const otherClient = await cancelOrderRequest(app, orderId, {
      headers: { 'x-forwarded-for': '198.51.100.4, 203.0.113.11' },
    });
    expect(otherClient.statusCode).toBe(200);
  });

  it('keys on the configured edge client-IP header and ignores X-Forwarded-For entirely', async () => {
    // Mirrors Render behind Cloudflare: the hop chain is not trustworthy, so the
    // edge-written header is the key and forwarded headers are ignored.
    app = await buildTestApp(pool, {
      writeRateLimitMax: 2,
      writeRateLimitWindowSeconds: 60,
      trustProxyHops: 0,
      rateLimitIpHeader: 'cf-connecting-ip',
    });
    const orderId = randomUUID();
    await insertCancelledOrder(pool, orderId);

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const response = await cancelOrderRequest(app, orderId, {
        headers: { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': `198.51.100.${attempt}` },
      });
      expect(response.statusCode, `attempt ${attempt}`).toBe(200);
    }

    // Same edge-attributed client, varying spoofed XFF: limited.
    const limited = await cancelOrderRequest(app, orderId, {
      headers: { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.99' },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // A different edge-attributed client has its own bucket.
    const other = await cancelOrderRequest(app, orderId, { headers: { 'cf-connecting-ip': '203.0.113.8' } });
    expect(other.statusCode).toBe(200);

    // IPv6 clients are accepted and lowercased into one bucket.
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const ipv6 = await cancelOrderRequest(app, orderId, { headers: { 'cf-connecting-ip': '2001:DB8::1' } });
      expect(ipv6.statusCode, `ipv6 attempt ${attempt}`).toBe(200);
    }
    const ipv6Limited = await cancelOrderRequest(app, orderId, { headers: { 'cf-connecting-ip': '2001:db8::1' } });
    expect(ipv6Limited.statusCode).toBe(429);

    // Missing or non-IP header values fall back to request.ip (127.0.0.1 under inject()).
    const malformed = await cancelOrderRequest(app, orderId, {
      headers: { 'cf-connecting-ip': 'not-an-ip, 203.0.113.7' },
    });
    expect(malformed.statusCode).toBe(200);
    const missing = await cancelOrderRequest(app, orderId);
    expect(missing.statusCode).toBe(200);
    const fallbackLimited = await cancelOrderRequest(app, orderId);
    expect(fallbackLimited.statusCode).toBe(429);
  });
});
