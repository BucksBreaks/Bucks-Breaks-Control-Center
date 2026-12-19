import { createPool, migrate, Db } from '../src/db.js';
import * as E from '../src/engine.js';
import { DIVISIONS, usePracticeSkus } from '../src/catalog.js';

// New listings get their SKU IDs from TikTok at startup; tests use practice SKUs instead.
usePracticeSkus();

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5433/bucks_test';

export async function freshDb(): Promise<Db> {
  const db = createPool(TEST_DB);
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  return db;
}

export const D = (name: string) => {
  const i = DIVISIONS.indexOf(name as any);
  if (i < 0) throw new Error('bad division ' + name);
  return i;
};

export async function rounds(db: Db, level: string) {
  const s = await E.getState(db);
  const l = s.view.find((v) => v.level === level)!;
  return { current: l.rounds.find((r) => r.status === 'current'), next: l.rounds.find((r) => r.status === 'next'), state: s };
}

export async function fillRound(db: Db, roundId: number, prefix: string, skip: number[] = []) {
  for (let d = 0; d < 8; d++) {
    if (skip.includes(d)) continue;
    const s = await E.getState(db);
    const r = s.view.flatMap((v) => v.rounds).find((x) => x.id === roundId)!;
    if (r.spots[d].claim) continue;
    await E.addManualClaim(db, 't', { roundId, division: d, buyer: `${prefix}${d}` });
  }
}

export async function expectUserError(p: Promise<unknown>, re: RegExp) {
  try { await p; } catch (e: any) {
    if (e.name !== 'UserError') throw e;
    if (!re.test(e.message)) throw new Error(`Wrong message: ${e.message}`);
    return;
  }
  throw new Error('Expected a UserError matching ' + re);
}
