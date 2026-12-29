import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrations.js';
import { createPool } from '../../src/db/pool.js';
import { testDatabaseUrl, testPool } from './helpers.js';

describe('database migrations', () => {
  it('applies every migration on a clean schema, records them, and is idempotent', async () => {
    const admin: Pool = testPool();
    const schema = `migration_check_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    let scopedPool: Pool | null = null;

    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      const url = new URL(testDatabaseUrl());
      url.searchParams.set('options', `-c search_path=${schema}`);
      scopedPool = createPool(url.toString(), { max: 2 });

      const firstRun = await runMigrations(scopedPool);
      expect(firstRun).toEqual(['001_create_orders.sql', '002_create_idempotency_keys.sql']);

      const secondRun = await runMigrations(scopedPool);
      expect(secondRun).toEqual([]);

      const applied = await scopedPool.query<{ version: string }>(
        'SELECT version FROM schema_migrations ORDER BY version',
      );
      expect(applied.rows.map((row) => row.version)).toEqual([
        '001_create_orders.sql',
        '002_create_idempotency_keys.sql',
      ]);

      const tables = await scopedPool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 ORDER BY table_name`,
        [schema],
      );
      expect(tables.rows.map((row) => row.table_name)).toEqual([
        'idempotency_keys',
        'order_items',
        'orders',
        'schema_migrations',
      ]);

      // Database-level constraints are active after migration.
      await expect(
        scopedPool.query(
          `INSERT INTO orders (id, customer_id, currency, status, total_minor, created_at, updated_at)
           VALUES ($1, $2, 'INR', 'refunded', 0, now(), now())`,
          [randomUUID(), randomUUID()],
        ),
      ).rejects.toThrow(/orders_status_check/);

      await expect(
        scopedPool.query(
          `INSERT INTO orders (id, customer_id, currency, status, total_minor, created_at, updated_at)
           VALUES ($1, $2, 'USD', 'pending', 0, now(), now())`,
          [randomUUID(), randomUUID()],
        ),
      ).rejects.toThrow(/orders_currency_check/);
    } finally {
      if (scopedPool) await scopedPool.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });
});
