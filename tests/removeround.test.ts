import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import { freshDb, rounds, fillRound, expectUserError, D } from './helpers.js';

let db: Db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db.end(); });

describe('remove a round opened by mistake', () => {
  it('empty current round removed → next round (with its buyers) becomes current, untouched', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const r69 = (await rounds(db, 'L3')).current!;
    await E.openRound(db, 't', 'L3', '1-1-1');
    const r70 = (await rounds(db, 'L3')).next!;
    await fillRound(db, r70.id, 'buyer', [7]);
    const before = JSON.stringify(r70.spots.length);
    const res = await E.removeRound(db, 't', r69.id);
    expect(res).toMatchObject({ level: 'L3', seq: r69.seq });
    const after = await rounds(db, 'L3');
    expect(after.next).toBeUndefined();
    expect(after.current!.id).toBe(r70.id);
    expect(after.current!.filled).toBe(7);
    expect(after.current!.spots[0].claim!.buyer).toBe('buyer0');
    expect(JSON.stringify(after.current!.spots.length)).toBe(before);
  });

  it('releases plucks inside it and plucks for its winners; refuses a round with a buyer', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D('AFC East') });
    await E.addManualClaim(db, 't', { roundId: L2.id, division: D('NFC East'), buyer: 'Keep' });
    await expectUserError(E.removeRound(db, 't', L2.id), /has buyers \(NFC East: Keep\)/);
    const res = await E.removeRound(db, 't', L3.id);
    expect(res.released).toBe(1);
    const l2 = (await rounds(db, 'L2')).current!;
    expect(l2.spots[D('AFC East')].claim).toBeNull();
    expect(l2.spots[D('NFC East')].claim!.buyer).toBe('Keep');
    expect((await rounds(db, 'L3')).current).toBeUndefined();
  });
});
