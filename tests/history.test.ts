import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import { roundHistory } from '../src/history.js';
import { freshDb, rounds, fillRound, D } from './helpers.js';

let db: Db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db.end(); });

describe('round history', () => {
  it('keeps who had each division after Clear all, with flip winners; newest round first', async () => {
    await E.openRound(db, 't', 'L1', '3');
    const L1 = (await rounds(db, 'L1')).current!;
    await fillRound(db, L1.id, 'main');
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 1, division: D('NFC North'), credit: 25 });
    await E.removeClaim(db, 't', L1.spots[0].claim?.id ?? (await rounds(db, 'L1')).current!.spots[0].claim!.id, 'typo');
    await E.addManualClaim(db, 't', { roundId: L1.id, division: 0, buyer: 'Fixed', payment: 'offplatform', amount: 60 });
    await E.openRound(db, 't', 'L3', '1-1-0');
    await E.clearAll(db, 't');
    expect((await rounds(db, 'L1')).current).toBeUndefined();

    const h = await roundHistory(db);
    expect(h.nights.length).toBe(1);
    expect(h.rounds.map((r) => `${r.level} ${r.seq} ${r.state}`)).toEqual(['L3 1 Cleared', 'L1 1 Cleared']);
    const r = h.rounds[1];
    expect(r.spots[0]).toEqual({ division: 'AFC East', buyer: 'Fixed', how: 'Off-platform' });
    expect(r.spots[D('NFC West')].buyer).toBe('main7');
    expect(r.flips).toEqual([{ card: 1, division: 'NFC North', winner: 'main5', credit: 25, team: null }]);
    expect(r.removed).toEqual([{ division: 'AFC East', buyer: 'main0', why: 'typo' }]);
  });

  it('shows open rounds as Current / Next and a pick of another night is honoured', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L3', '1-1-1');
    const h = await roundHistory(db);
    expect(h.rounds.map((r) => r.state)).toEqual(['Next', 'Current']);
    expect((await roundHistory(db, '2001-01-01')).rounds).toEqual([]);
  });
});
