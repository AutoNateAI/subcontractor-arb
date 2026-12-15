import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';

pg.types.setTypeParser(1082, value => value);

export const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  database: process.env.PGDATABASE ?? 'subcontractor_arb',
  application_name: 'subcontractor-arb',
  connectionTimeoutMillis: 10_000,
});

export async function transaction(task) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await task(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate() {
  const dir = new URL('../migrations/', import.meta.url);
  const files = (await readdir(dir)).filter(file => file.endsWith('.sql')).sort();
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(417800)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    const applied = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(row => row.name));
    for (const file of files) {
      if (applied.has(file)) continue;
      await client.query(await readFile(new URL(file, dir), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      console.log(`Applied ${file}`);
    }
  });
}

export async function withImportLock(key, task) {
  const client = await db.connect();
  try {
    const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [key]);
    if (!lock.acquired) throw new Error('An import for this source is already running.');
    try {
      return await task();
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [key]);
    }
  } finally {
    client.release();
  }
}
