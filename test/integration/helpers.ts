import 'dotenv/config';
import type { FastifyInstance, FastifyServerOptions, InjectOptions, LightMyRequestResponse } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app.js';
import type { AppConfig } from '../../src/config.js';
import { runMigrations } from '../../src/db/migrations.js';
import { createPool } from '../../src/db/pool.js';
import type { CreateOrderInput } from '../../src/orders/order.types.js';

export const TEST_API_KEY = 'test_write_key_0123456789abcdef';

export const CUSTOMER_ID = 'e0d71492-f936-4f92-aead-8c89fb569049';
export const OTHER_CUSTOMER_ID = '9a7b6c5d-4e3f-4a2b-8c1d-0e9f8a7b6c5d';
export const PRODUCT_A = 'f458df04-bb13-4c78-8d03-ea564b7f7fd0';
export const PRODUCT_B = '2f0e7d4c-1b6a-4f0e-9f3d-5c2b1a0d9e8f';
export const MISSING_ORDER_ID = '614639c3-3683-4812-9108-84a67294998d';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Refuses to run tests against anything whose database name does not end in _test. */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Copy .env.example to .env and create the orders_test database (see README).',
    );
  }
  let databaseName: string;
  try {
    databaseName = new URL(url).pathname.replace(/^\//, '');
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (!databaseName.endsWith('_test')) {
    throw new Error(`Refusing to run integration tests against database "${databaseName}": name must end with _test.`);
  }
  return url;
}

export function testPool(): Pool {
  return createPool(testDatabaseUrl(), { max: 20 });
}

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    host: '127.0.0.1',
    port: 3000,
    databaseUrl: testDatabaseUrl(),
    orderWriteApiKey: TEST_API_KEY,
    trustProxyHops: 0,
    rateLimitIpHeader: null,
    writeRateLimitMax: 1000,
    writeRateLimitWindowSeconds: 60,
    bodyLimitBytes: 65_536,
    logLevel: 'silent',
    shutdownTimeoutMs: 1_000,
    idempotencyClientId: 'test-client',
    ...overrides,
  };
}

export async function setupTestDatabase(): Promise<Pool> {
  const pool = testPool();
  await runMigrations(pool);
  return pool;
}

export async function buildTestApp(
  pool: Pool,
  overrides: Partial<AppConfig> = {},
  logger: FastifyServerOptions['logger'] = false,
): Promise<FastifyInstance> {
  const app = await buildApp({ config: testConfig(overrides), pool, logger });
  await app.ready();
  return app;
}

export async function truncateAll(pool: Pool): Promise<void> {
  await pool.query('TRUNCATE TABLE idempotency_keys, order_items, orders CASCADE');
}

export function defaultCreateBody(overrides: Partial<CreateOrderInput> = {}): CreateOrderInput {
  return {
    customerId: CUSTOMER_ID,
    currency: 'INR',
    lineItems: [
      { productId: PRODUCT_A, quantity: 2, unitPriceMinor: 199_900 },
      { productId: PRODUCT_B, quantity: 1, unitPriceMinor: 49_900 },
    ],
    ...overrides,
  };
}

export const TOTAL_FOR_DEFAULT_BODY = 449_700;

export function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { 'content-type': 'application/json', ...extra };
}

export function writeHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { 'content-type': 'application/json', 'x-api-key': TEST_API_KEY, ...extra };
}

export function createOrderRequest(
  app: FastifyInstance,
  options: { body?: unknown; apiKey?: string | null; headers?: Record<string, string> } = {},
): Promise<LightMyRequestResponse> {
  const { body = defaultCreateBody(), apiKey = TEST_API_KEY, headers = {} } = options;
  const finalHeaders: Record<string, string> = { ...headers };
  if (apiKey !== null && finalHeaders['x-api-key'] === undefined) finalHeaders['x-api-key'] = apiKey;
  if (typeof body === 'object' && body !== null && finalHeaders['content-type'] === undefined) {
    finalHeaders['content-type'] = 'application/json';
  }
  return app.inject({ method: 'POST', url: '/v1/orders', headers: finalHeaders, payload: body as InjectOptions['payload'] });
}

export async function createOrder(
  app: FastifyInstance,
  options: { body?: unknown; apiKey?: string | null; headers?: Record<string, string> } = {},
): Promise<Record<string, unknown>> {
  const response = await createOrderRequest(app, options);
  if (response.statusCode !== 201) {
    throw new Error(`Expected 201 from create, got ${response.statusCode}: ${response.body}`);
  }
  return response.json() as Record<string, unknown>;
}

export async function createOrderId(app: FastifyInstance, body?: unknown): Promise<string> {
  const order = await createOrder(app, body === undefined ? {} : { body });
  return order.id as string;
}

export function patchOrderRequest(
  app: FastifyInstance,
  orderId: string,
  body: unknown,
  options: { apiKey?: string | null; headers?: Record<string, string> } = {},
): Promise<LightMyRequestResponse> {
  const { apiKey = TEST_API_KEY, headers = {} } = options;
  const finalHeaders: Record<string, string> = jsonHeaders(headers);
  if (apiKey !== null) finalHeaders['x-api-key'] = apiKey;
  return app.inject({ method: 'PATCH', url: `/v1/orders/${orderId}`, headers: finalHeaders, payload: body as InjectOptions['payload'] });
}

export function cancelOrderRequest(
  app: FastifyInstance,
  orderId: string,
  options: { apiKey?: string | null; headers?: Record<string, string>; url?: string } = {},
): Promise<LightMyRequestResponse> {
  const { apiKey = TEST_API_KEY, headers = {}, url = `/v1/orders/${orderId}/cancel` } = options;
  const finalHeaders: Record<string, string> = { ...headers };
  if (apiKey !== null) finalHeaders['x-api-key'] = apiKey;
  return app.inject({ method: 'POST', url, headers: finalHeaders });
}

export function getOrderRequest(
  app: FastifyInstance,
  orderId: string,
  headers: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url: `/v1/orders/${orderId}`, headers });
}

export function expectUuid(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`Expected a lowercase UUID, received: ${String(value)}`);
  }
}

export function expectIsoTimestamp(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !ISO_TIMESTAMP_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`Expected an ISO 8601 UTC timestamp, received: ${String(value)}`);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Inserts an already-cancelled order directly, used to probe write limits without setup writes. */
export async function insertCancelledOrder(pool: Pool, id: string): Promise<void> {
  await pool.query(
    `INSERT INTO orders (id, customer_id, currency, status, total_minor, created_at, updated_at)
     VALUES ($1, $2, 'INR', 'cancelled', 0, now(), now())`,
    [id, CUSTOMER_ID],
  );
}

/**
 * Installs a temporary trigger that fails any order_items insert with the given
 * quantity. Used to prove transactions roll back partial writes.
 */
export async function installFailureTrigger(pool: Pool, quantity: number): Promise<void> {
  await pool.query(`
    CREATE OR REPLACE FUNCTION test_fail_order_items() RETURNS trigger AS $$
    BEGIN
      IF NEW.quantity = ${Number(quantity)} THEN
        RAISE EXCEPTION 'simulated order_items failure';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `);
  await pool.query('DROP TRIGGER IF EXISTS test_fail_order_items_trigger ON order_items');
  await pool.query(
    `CREATE TRIGGER test_fail_order_items_trigger
     BEFORE INSERT ON order_items
     FOR EACH ROW EXECUTE FUNCTION test_fail_order_items()`,
  );
}

export async function removeFailureTrigger(pool: Pool): Promise<void> {
  await pool.query('DROP TRIGGER IF EXISTS test_fail_order_items_trigger ON order_items');
  await pool.query('DROP FUNCTION IF EXISTS test_fail_order_items()');
}
