import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Returns a pool, or null when DATABASE_URL is not configured (offline mode keeps working). */
export function createPool(env = process.env) {
  if (!env.DATABASE_URL) return null;
  const ssl = env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, ssl, max: Number(env.DATABASE_POOL_MAX) || 10, connectionTimeoutMillis: 5000 });
  pool.on('error', (err) => console.error('[db] idle client error', err.message));
  return pool;
}

/** Applies server/migrations/*.sql in order, once each. Never drops anything. */
export async function migrate(pool, dir = path.resolve(here, '../migrations')) {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      console.log(`[db] applied ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
