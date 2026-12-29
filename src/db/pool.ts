import { Pool, type PoolConfig } from 'pg';

/** Creates the application connection pool with finite timeouts so a stuck DB cannot hang requests forever. */
export function createPool(databaseUrl: string, overrides: PoolConfig = {}): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
    statement_timeout: 10_000,
    application_name: 'order-management-api',
    ...overrides,
  });
}
