import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

/** Fixed key so concurrent instances serialize schema changes through one advisory lock. */
const MIGRATION_LOCK_KEY = 724_001_337;

/** Resolves to <project-root>/migrations from both src/db and dist/db. */
export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

/**
 * Applies pending SQL migrations in filename order. Each migration runs in its
 * own transaction and is recorded in schema_migrations. Safe to run repeatedly
 * and from multiple instances at once.
 */
export async function runMigrations(pool: Pool, migrationsDir = DEFAULT_MIGRATIONS_DIR): Promise<string[]> {
  const files = (await readdir(migrationsDir))
    .filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name))
    .sort();

  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await client.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           version TEXT PRIMARY KEY,
           applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
         )`,
      );

      const appliedRows = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
      const applied = new Set(appliedRows.rows.map((row) => row.version));
      const newlyApplied: string[] = [];

      for (const file of files) {
        if (applied.has(file)) continue;
        const sql = await readFile(path.join(migrationsDir, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
          await client.query('COMMIT');
          newlyApplied.push(file);
        } catch (error) {
          await client.query('ROLLBACK');
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(`Migration ${file} failed: ${reason}`);
        }
      }

      return newlyApplied;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
