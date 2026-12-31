import pg from 'pg';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function createPool(url: string): Db {
  const ssl = /render\.com|sslmode=require/.test(url) ? { rejectUnauthorized: false } : undefined;
  // 20: the order reader, stock puller and live-update listener each hold one, and a busy stream needs room
  // for every screen's refresh plus operator taps. Render Postgres allows 100 (two instances overlap during a deploy).
  const pool = new pg.Pool({ connectionString: url, max: 20, ssl });
  pool.on('error', (e) => console.error('[db] idle client error', e.message));
  return pool;
}

export async function migrate(db: Db): Promise<void> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sql = readFileSync(path.join(dir, 'schema.sql'), 'utf8');
  await db.query('select pg_advisory_lock(7001)');
  try {
    await db.query(sql);
    await db.query(
      `insert into board (id, display_token) values (1, $1) on conflict (id) do nothing`,
      [randomBytes(12).toString('hex')],
    );
  } finally {
    await db.query('select pg_advisory_unlock(7001)');
  }
}

/**
 * Runs fn in one transaction. Every change to the suppy takes the board row lock
 * for the few milliseconds of the transaction only (never across a TikTok call),
 * bumps the version and notifies screens.
 */
export async function boardTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  try {
    await tx.query('begin');
    await tx.query('select id from board where id = 1 for update');
    const result = await fn(tx);
    await tx.query('update board set version = version + 1 where id = 1');
    await tx.query(`select pg_notify('board_changed', '1')`);
    await tx.query('commit');
    return result;
  } catch (e) {
    await tx.query('rollback').catch(() => {});
    throw e;
  } finally {
    tx.release();
  }
}

export async function audit(tx: Tx | Db, actor: string, action: string, detail: unknown): Promise<void> {
  await tx.query('insert into audit_log (actor, action, detail) values ($1, $2, $3)', [actor, action, JSON.stringify(detail ?? null)]);
}
