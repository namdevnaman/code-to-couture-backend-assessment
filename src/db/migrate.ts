import 'dotenv/config';
import { Pool } from 'pg';
import { ConfigError, loadConfig } from '../config.js';
import { runMigrations } from './migrations.js';

async function main(): Promise<void> {
  const env = { ...process.env };
  // The migration CLI only needs the database connection; the application key
  // is validated by the server at startup.
  if (!env.ORDER_WRITE_API_KEY) env.ORDER_WRITE_API_KEY = 'migration-cli-placeholder-key';
  const config = loadConfig(env);

  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: 1,
    connectionTimeoutMillis: 10_000,
    query_timeout: 30_000,
  });

  try {
    const applied = await runMigrations(pool);
    if (applied.length === 0) {
      console.log('Database schema is up to date.');
    } else {
      for (const name of applied) console.log(`Applied migration ${name}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof ConfigError || error instanceof Error ? error.message : String(error);
  console.error(`Migration failed: ${message}`);
  process.exitCode = 1;
});
