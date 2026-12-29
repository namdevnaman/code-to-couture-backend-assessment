import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLoggerOptions } from '../../src/logger.js';
import {
  TEST_API_KEY,
  buildTestApp,
  createOrderRequest,
  defaultCreateBody,
  setupTestDatabase,
  testConfig,
  truncateAll,
} from './helpers.js';

let pool: Pool;
let app: FastifyInstance;
let logLines: string[];

const WRONG_KEY = 'wrong-api-key-that-must-never-be-logged-0000';
const BODY_CANARY = 'body-canary-that-must-never-be-logged';

beforeAll(async () => {
  pool = await setupTestDatabase();
  logLines = [];
  const config = testConfig({ logLevel: 'info' });
  const logger = createLoggerOptions(config, {
    write(line: string) {
      logLines.push(line);
    },
  });
  app = await buildTestApp(pool, { logLevel: 'info' }, logger);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  logLines.length = 0;
  await truncateAll(pool);
});

describe('structured logging and redaction', () => {
  it('logs request metadata with requestId but never API keys or request body content', async () => {
    const created = await createOrderRequest(app);
    expect(created.statusCode).toBe(201);
    const requestId = created.headers['x-request-id'] as string;

    const unauthorized = await createOrderRequest(app, { apiKey: WRONG_KEY });
    expect(unauthorized.statusCode).toBe(401);

    const invalidBody = await createOrderRequest(app, {
      body: { ...defaultCreateBody(), extra: BODY_CANARY },
    });
    expect(invalidBody.statusCode).toBe(400);

    const output = logLines.join('\n');
    expect(output.length).toBeGreaterThan(0);
    expect(output).toContain(requestId);
    expect(output).toContain('/v1/orders');
    expect(output).not.toContain(TEST_API_KEY);
    expect(output).not.toContain(WRONG_KEY);
    expect(output).not.toContain(BODY_CANARY);
    expect(output).not.toContain('"lineItems"');

    // Every log line is valid JSON with structured fields.
    for (const line of logLines) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(parsed.service).toBe('order-management-api');
      expect(parsed.env).toBe('test');
    }
  });
});
