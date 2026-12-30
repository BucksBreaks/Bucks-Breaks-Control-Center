import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Db } from '../src/db.js';
import { boardTx } from '../src/db.js';
import * as E from '../src/engine.js';
import { parseFeederFormat, parseMainFormat } from '../src/format.js';
import { freshDb, D, rounds, fillRound, expectUserError } from './helpers.js';

let db: Db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db.end(); });

const balance = async (buyer: string) => {
  const s = await E.getState(db);
  return Number(s.credits.find((c) => c.buyer_key === buyer.toLowerCase())?.balance ?? 0);
};

describe('formats', () => {
  it('parses feeder formats', () => {
    expect(parseFeederFormat('1-1-1').cardAwards).toEqual([1, 1, 1]);
    expect(parseFeederFormat('1-1-0').cardAwards).toEqual([1, 1]);
    expect(parseFeederFormat('1-1-2')).toMatchObject({ cardAwards: [1, 1, 2], totalAwards: 4 });
    expect(parseFeederFormat('2-1-1').totalAwards).toBe(4);
    expect(parseFeederFormat('1-1-1-1-1').cardAwards.length).toBe(5);
    expect(() => parseFeederFormat('0-0-0')).toThrow();
    expect(() => parseFeederFormat('abc')).toThrow();
    expect(() => parseFeederFormat('1-1-1-1-1-1')).toThrow();
    expect(parseMainFormat('4').winners).toBe(4);
    expect(() => parseMainFormat('9')).toThrow();
  });
});

describe('S1: a full night through all three levels', () => {
  it('runs L3 → L2 → L1 with plucks, next rounds, green plucks, transfers and credit', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    await E.openRound(db, 't', 'L1', '3');
    let L3 = (await rounds(db, 'L3')).current!;
    let L2 = (await rounds(db, 'L2')).current!;
    let L1 = (await rounds(db, 'L1')).current!;

    // Plucks: 3 L2 spots for L3 winners, 3 L1 spots for L2 winners.
    for (const d of ['AFC East', 'NFC North', 'NFC West']) await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D(d) });
    for (const d of ['AFC West', 'NFC South', 'AFC North']) await E.reserveSpot(db, 't', { sourceRoundId: L2.id, targetRoundId: L1.id, division: D(d) });
    await expectUserError(E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D('AFC South') }), /already has 3/);

    await fillRound(db, L3.id, 'l3-');
    await fillRound(db, L2.id, 'l2-');
    await fillRound(db, L1.id, 'l1-');
    L2 = (await rounds(db, 'L2')).current!;
    expect(L2.filled).toBe(5);
    expect(L2.reserved).toBe(3);

    // L2 can't finish while its plucked spots are still waiting for L3 winners.
    await expectUserError(E.completeRound(db, 't', L2.id), /no buyer yet/);

    // L3 filled → open next L3 (1-1-0) while flipping; green plucks go into L2's next round.
    await E.openRound(db, 't', 'L3', '1-1-0');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L3next = (await rounds(db, 'L3')).next!;
    const L2next = (await rounds(db, 'L2')).next!;
    await E.reserveSpot(db, 't', { sourceRoundId: L3next.id, targetRoundId: L2next.id, division: D('AFC South') });
    await E.reserveSpot(db, 't', { sourceRoundId: L3next.id, targetRoundId: L2next.id, division: D('NFC East') });

    // Flip L3 and assign destinations.
    await expectUserError(E.completeRound(db, 't', L3.id), /Flip all 3/);
    L3 = (await rounds(db, 'L3')).current!;
    const winners = [['AFC North', 'AFC East'], ['AFC South', 'NFC North'], ['NFC East', 'NFC West']];
    for (let i = 0; i < 3; i++) {
      const { cardId } = await E.setCard(db, 't', { roundId: L3.id, cardNo: i + 1, division: D(winners[i][0]) });
      L3 = (await rounds(db, 'L3')).current!;
      const pl = L3.plucks.find((p) => p.name === winners[i][1])!;
      await E.setCardDestinations(db, 't', cardId, [pl.claimId]);
    }
    const res = await E.completeRound(db, 't', L3.id);
    expect(res.summary).toEqual(['l3-1 → L2 AFC East', 'l3-2 → L2 NFC North', 'l3-4 → L2 NFC West']);

    // L3 next promoted to current, keeping its green plucks.
    const after = await rounds(db, 'L3');
    expect(after.current!.id).toBe(L3next.id);
    expect(after.current!.plucks.map((p) => p.name).sort()).toEqual(['AFC South', 'NFC East']);
    expect(after.next).toBeUndefined();

    // L2 is now complete with 8 buyers; flip and move winners to L1.
    L2 = (await rounds(db, 'L2')).current!;
    expect(L2.filled).toBe(8);
    expect(L2.spots[D('AFC East')].claim!.buyer).toBe('l3-1');
    const l2w = [['AFC East', 'AFC West'], ['NFC South', 'NFC South'], ['AFC North', 'AFC North']];
    for (let i = 0; i < 3; i++) {
      const { cardId } = await E.setCard(db, 't', { roundId: L2.id, cardNo: i + 1, division: D(l2w[i][0]) });
      L2 = (await rounds(db, 'L2')).current!;
      await E.setCardDestinations(db, 't', cardId, [L2.plucks.find((p) => p.name === l2w[i][1])!.claimId]);
    }
    await E.completeRound(db, 't', L2.id);
    L1 = (await rounds(db, 'L1')).current!;
    expect(L1.filled).toBe(8);
    expect(L1.spots[D('AFC West')].claim!.buyer).toBe('l3-1'); // L3 winner → L2 → L1
    expect((await rounds(db, 'L2')).current!.id).toBe(L2next.id);

    // Main: 3 winners with credit.
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 1, division: D('AFC West'), credit: 50 });
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 2, division: D('NFC East'), credit: 25 });
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 3, division: D('AFC West'), credit: 10 });
    await E.completeRound(db, 't', L1.id);
    expect(await balance('l3-1')).toBe(60);
    expect(await balance('l1-4')).toBe(25);

    // Spending credit on a spot reduces the balance; removing the spot refunds it.
    const L2now = (await rounds(db, 'L2')).current!;
    const { claimId } = await E.addManualClaim(db, 't', { roundId: L2now.id, division: D('AFC West'), buyer: 'L3-1', payment: 'credit', amount: 40 });
    expect(await balance('l3-1')).toBe(20);
    await E.removeClaim(db, 't', claimId);
    expect(await balance('l3-1')).toBe(60);
    await E.adjustCredit(db, 't', { buyer: 'l3-1', amount: 60, direction: 'spend', note: 'helmet break' });
    expect(await balance('l3-1')).toBe(0);
  });

  it('1-1-2: one winner gets two destinations', async () => {
    await E.openRound(db, 't', 'L3', '1-1-2');
    await E.openRound(db, 't', 'L2', '1-1-1');
    let L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    for (const d of ['AFC East', 'AFC North', 'AFC South', 'AFC West']) await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D(d) });
    await fillRound(db, L3.id, 'x');
    L3 = (await rounds(db, 'L3')).current!;
    const ids = L3.plucks.map((p) => p.claimId);
    const c1 = await E.setCard(db, 't', { roundId: L3.id, cardNo: 1, division: 0 });
    const c2 = await E.setCard(db, 't', { roundId: L3.id, cardNo: 2, division: 1 });
    const c3 = await E.setCard(db, 't', { roundId: L3.id, cardNo: 3, division: 7 });
    await E.setCardDestinations(db, 't', c1.cardId, [ids[0]]);
    await E.setCardDestinations(db, 't', c2.cardId, [ids[1]]);
    await expectUserError(E.setCardDestinations(db, 't', c3.cardId, [ids[2], ids[3], ids[0]]), /awards 2/);
    await E.setCardDestinations(db, 't', c3.cardId, [ids[2]]);
    await expectUserError(E.completeRound(db, 't', L3.id), /Card 3 .* needs 2/);
    await E.setCardDestinations(db, 't', c3.cardId, [ids[2], ids[3]]);
    const r = await E.completeRound(db, 't', L3.id);
    expect(r.summary).toEqual(['x0 → L2 AFC East', 'x1 → L2 AFC North', 'x7 → L2 AFC South', 'x7 → L2 AFC West']);
  });

  it('direct L3 → L1 and L2 → L2 is refused', async () => {
    await E.openRound(db, 't', 'L3', '1-1-0');
    await E.openRound(db, 't', 'L2', '1-1-0');
    await E.openRound(db, 't', 'L1', '1');
    const L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    const L1 = (await rounds(db, 'L1')).current!;
    await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L1.id, division: 0 });
    await expectUserError(E.reserveSpot(db, 't', { sourceRoundId: L2.id, targetRoundId: L2.id, division: 1 }), /lower level/);
    await expectUserError(E.reserveSpot(db, 't', { sourceRoundId: L1.id, targetRoundId: L2.id, division: 1 }), /Main winners/);
  });

  it('never allows two rounds ahead, and two-level / one-level suppies work', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L3', '1-1-1');
    await expectUserError(E.openRound(db, 't', 'L3', '1-1-1'), /already has a next/);
    await expectUserError(E.setLevels(db, 't', ['L2', 'L1']), /Finish or clear/);
    await E.clearAll(db, 't');
    await E.setLevels(db, 't', ['L2', 'L1']);
    await expectUserError(E.openRound(db, 't', 'L3', '1-1-1'), /isn't used/);
    await E.openRound(db, 't', 'L1', '2');
    await E.setLevels(db, 't', ['L1']).catch(() => {}); // refused while L1 open
    const s = await E.getState(db);
    expect(s.levels).toEqual(['L2', 'L1']);
  });

  it('format planner suggests the next feeder format from free downstream spots', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await fillRound(db, L2.id, 'b', [0, 1]);
    const s = await E.getState(db);
    expect(s.view.find((v) => v.level === 'L3')!.suggestion).toBe('1-1-0');
  });
});

describe('S6: no overwrite under concurrency', () => {
  it('50 simultaneous claims on one spot → exactly one owner', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) =>
      E.addManualClaim(db, 't', { roundId: L2.id, division: 3, buyer: 'racer' + i })));
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected.every((r) => r.reason.name === 'UserError' || r.reason.code === '23505')).toBe(true);
    const n = await db.query(`select count(*)::int n from claims where round_id = $1 and division = 3 and status = 'active'`, [L2.id]);
    expect(n.rows[0].n).toBe(1);
  });

  it('mixed concurrent manual + TikTok + pluck on all 8 spots keeps one owner per spot', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    const ops: Promise<unknown>[] = [];
    for (let d = 0; d < 8; d++) {
      ops.push(E.addManualClaim(db, 't', { roundId: L2.id, division: d, buyer: 'm' + d }));
      ops.push(boardTx(db, (tx) => E.placeTikTokLine(tx, { orderId: 'o' + d, lineId: 'l', skuId: 's', productId: 'p', level: 'L2', division: d, buyer: 'tt' + d, buyerRef: null })));
      if (d < 3) ops.push(E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: d }));
    }
    await Promise.allSettled(ops);
    const rows = (await db.query(`select division, kind, status from claims where round_id = $1`, [L2.id])).rows;
    for (let d = 0; d < 8; d++) expect(rows.filter((r) => r.division === d && r.status === 'active').length).toBe(1);
    // Every TikTok buyer was placed (shop precedence) — none lost.
    expect(rows.filter((r) => r.kind === 'tiktok' && r.status === 'active').length).toBe(8);
    // Nothing silently disappeared: displaced entries are bumped, not deleted.
    const lostManual = rows.filter((r) => r.kind === 'manual' && r.status === 'removed').length;
    expect(lostManual).toBe(0);
  });
});

describe('shop precedence (B10)', () => {
  it('TikTok buyer takes the spot; manual buyer moves to the first open division with an alert', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.addManualClaim(db, 't', { roundId: L2.id, division: D('AFC East'), buyer: 'Manny' });
    await E.addManualClaim(db, 't', { roundId: L2.id, division: D('AFC North'), buyer: 'Other' });
    const r = await boardTx(db, (tx) => E.placeTikTokLine(tx, { orderId: '1', lineId: '1', skuId: 's', productId: 'p', level: 'L2', division: D('AFC East'), buyer: 'Tok', buyerRef: 'u1' }));
    expect(r.result).toBe('placed_displaced');
    const s = (await rounds(db, 'L2')).current!;
    expect(s.spots[D('AFC East')].claim!.buyer).toBe('Tok');
    expect(s.spots[D('AFC South')].claim!.buyer).toBe('Manny');
    expect(s.spots[D('AFC South')].claim!.flag).toMatch(/Moved from AFC East/);
    expect(s.spots[D('AFC South')].claim!.stockDone).toBe(false);
    const st = await E.getState(db);
    expect(st.alerts[0].message).toMatch(/Manny was moved to AFC South/);
  });

  it('same buyer typed by hand first is matched, not duplicated', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.addManualClaim(db, 't', { roundId: L2.id, division: 4, buyer: '@Fast_Buyer' });
    const r = await boardTx(db, (tx) => E.placeTikTokLine(tx, { orderId: '9', lineId: '1', skuId: 's', productId: 'p', level: 'L2', division: 4, buyer: 'fast_buyer', buyerRef: 'u9' }));
    expect(r.result).toBe('matched_manual');
    const n = await db.query(`select count(*)::int n from claims where status = 'active'`);
    expect(n.rows[0].n).toBe(1);
  });

  it('spot held by another TikTok buyer → conflict alert, never overwritten', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    await boardTx(db, (tx) => E.placeTikTokLine(tx, { orderId: '1', lineId: '1', skuId: 's', productId: 'p', level: 'L2', division: 0, buyer: 'First', buyerRef: null }));
    const r = await boardTx(db, (tx) => E.placeTikTokLine(tx, { orderId: '2', lineId: '1', skuId: 's', productId: 'p', level: 'L2', division: 0, buyer: 'Second', buyerRef: null }));
    expect(r.result).toBe('conflict');
    const s = (await rounds(db, 'L2')).current!;
    expect(s.spots[0].claim!.buyer).toBe('First');
    expect((await E.getState(db)).alerts[0].message).toMatch(/Second was NOT placed/);
  });

  it('full round: displaced manual buyer is bumped (kept, with alert), not deleted', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await fillRound(db, L2.id, 'm');
    await boardTx(db, (tx) => E.placeTikTokLine(tx, { orderId: '1', lineId: '1', skuId: 's', productId: 'p', level: 'L2', division: 2, buyer: 'Tok', buyerRef: null }));
    const s = (await rounds(db, 'L2')).current!;
    expect(s.bumped.map((b) => b.buyer)).toEqual(['m2']);
    // Operator can put the bumped buyer into a next round spot... here: move back after removing Tok is refused? Moving into a free spot works:
    await E.openRound(db, 't', 'L2', '1-1-1');
  });

  it('TikTok order goes to the next round once it is open', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L3', '1-1-0');
    await boardTx(db, (tx) => E.placeTikTokLine(tx, { orderId: '1', lineId: '1', skuId: 's', productId: 'p', level: 'L3', division: 0, buyer: 'Q', buyerRef: null }));
    const { current, next } = await rounds(db, 'L3');
    expect(current!.spots[0].claim).toBeNull();
    expect(next!.spots[0].claim!.buyer).toBe('Q');
  });
});

describe('auto-assign destinations (Bailey, 5 Dec)', () => {
  it('each flipped winner takes the next plucked spot, top to bottom', async () => {
    await E.openRound(db, 't', 'L3', '1-1-2');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    for (const d of ['NFC West', 'AFC South', 'NFC East', 'AFC East']) await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D(d) });
    await fillRound(db, L3.id, 'w');
    await E.setCard(db, 't', { roundId: L3.id, cardNo: 1, division: D('NFC South') });
    await E.setCard(db, 't', { roundId: L3.id, cardNo: 2, division: D('AFC West') });
    await E.setCard(db, 't', { roundId: L3.id, cardNo: 3, division: D('AFC East') });
    const r = await E.completeRound(db, 't', L3.id);
    expect(r.summary).toEqual(['w6 → L2 AFC East', 'w3 → L2 AFC South', 'w0 → L2 NFC East', 'w0 → L2 NFC West']);
  });
});

describe('change payment after the spot is secured (Bailey, 5 Dec)', () => {
  it('manual to credit takes from the balance; credit to off-platform gives it back', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.adjustCredit(db, 't', { buyer: 'Pat', amount: 100, direction: 'add', reason: 'main_win' });
    const { claimId } = await E.addManualClaim(db, 't', { roundId: L2.id, division: 2, buyer: 'Pat' });
    await E.setPayment(db, 't', claimId, 'credit', 35);
    expect(await balance('pat')).toBe(65);
    await E.setPayment(db, 't', claimId, 'credit', 40);
    expect(await balance('pat')).toBe(60);
    await E.setPayment(db, 't', claimId, 'offplatform', 40);
    expect(await balance('pat')).toBe(100);
    const c = (await rounds(db, 'L2')).current!.spots[2].claim!;
    expect(c.payment).toBe('offplatform');
    expect(c.buyer).toBe('Pat');
  });
});

describe('clear all credit at the end of the night (Bailey, 6 Dec)', () => {
  it('sets every balance to $0 without erasing history; needs CLEAR typed', async () => {
    await E.adjustCredit(db, 't', { buyer: 'Pat', amount: 100, direction: 'add', reason: 'main_win' });
    await E.adjustCredit(db, 't', { buyer: 'Sam', amount: 40, direction: 'add', reason: 'main_win' });
    await E.adjustCredit(db, 't', { buyer: 'Sam', amount: 15.5, direction: 'spend' });
    await expect(E.clearAllCredit(db, 't', { confirm: 'clear' })).rejects.toThrow(/Type CLEAR/);
    expect(await balance('pat')).toBe(100);
    const r = await E.clearAllCredit(db, 't', { confirm: 'CLEAR' });
    expect(r).toEqual({ cleared: 2, total: 124.5 });
    expect(await balance('pat')).toBe(0);
    expect(await balance('sam')).toBe(0);
    expect((await E.getState(db)).credits).toEqual([]);
    const hist = await E.creditHistory(db, 'Sam');
    expect(hist).toHaveLength(3);
    expect(hist[0]).toMatchObject({ reason: 'cleared', note: 'Cleared at end of night (was $24.50)' });
    expect(Number(hist[0].amount)).toBe(-24.5);
    // nothing open: clearing again does nothing
    expect(await E.clearAllCredit(db, 't', { confirm: 'CLEAR' })).toEqual({ cleared: 0, total: 0 });
    // new credit after clearing starts from $0
    await E.adjustCredit(db, 't', { buyer: 'Pat', amount: 25, direction: 'add', reason: 'main_win' });
    expect(await balance('pat')).toBe(25);
  });
});

describe('buyer name suggestions (Bailey, 6 Dec)', () => {
  it('lists each known buyer once, newest spelling, from credit, spots and TikTok orders', async () => {
    await E.adjustCredit(db, 't', { buyer: 'big_dom', amount: 10, direction: 'add', reason: 'main_win' });
    await E.adjustCredit(db, 't', { buyer: '@Big_Dom', amount: 5, direction: 'add', reason: 'main_win' });
    await E.openRound(db, 't', 'L3', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    await E.addManualClaim(db, 't', { roundId: L3.id, division: 1, buyer: 'Fake  Spot Buyer' });
    await db.query(`insert into order_lines (order_id, line_id, buyer, result) values ('o1','l1','tok.user_9','placed')`);
    const names: string[] = (await E.getState(db)).names;
    expect(names.filter((n) => n.toLowerCase().replace(/^@/, '') === 'big_dom')).toEqual(['@Big_Dom']);
    expect(names).toContain('Fake  Spot Buyer');
    expect(names).toContain('tok.user_9');
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('breaker screen: reserved for this round vs the next round (Bailey, 7 Dec)', () => {
  it('marks spots held for the next round winners apart from the current round winners', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const { current: L3, next: L3next } = await rounds(db, 'L3');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.reserveSpot(db, 't', { sourceRoundId: L3!.id, targetRoundId: L2.id, division: D('AFC East') });
    await E.reserveSpot(db, 't', { sourceRoundId: L3next!.id, targetRoundId: L2.id, division: D('AFC West') });
    const d = await E.getDisplayState(db);
    const spots = d.levels.find((l: any) => l.level === 'L2')!.rounds.find((r: any) => r.status === 'current')!.spots;
    expect(spots.find((s: any) => s.name === 'AFC East')).toMatchObject({ buyer: null, reserved: true, reservedNext: false });
    expect(spots.find((s: any) => s.name === 'AFC West')).toMatchObject({ buyer: null, reserved: true, reservedNext: true });
    expect(spots.find((s: any) => s.name === 'NFC East')).toMatchObject({ reserved: false, reservedNext: false });
  });
});

describe('fix a typo in a buyer name (Bailey, 7 Dec)', () => {
  it('renames a hand-typed buyer; credit moves to the right person; TikTok names are left alone', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    await E.adjustCredit(db, 't', { buyer: 'Rob', amount: 100, direction: 'add', reason: 'main_win' });
    const { claimId } = await E.addManualClaim(db, 't', { roundId: L3.id, division: D('AFC East'), buyer: 'ROn', payment: 'credit', amount: 30 });
    expect(await balance('ron')).toBe(-30);
    await E.renameClaim(db, 't', claimId, ' Rob ');
    expect((await rounds(db, 'L3')).current!.spots[D('AFC East')].claim!.buyer).toBe('Rob');
    expect(await balance('ron')).toBe(0);
    expect(await balance('rob')).toBe(70);
    await expectUserError(E.renameClaim(db, 't', claimId, '  '), /buyer name/);
    // plain manual spot: name only
    const { claimId: c2 } = await E.addManualClaim(db, 't', { roundId: L3.id, division: D('AFC North'), buyer: 'Chesehead' });
    await E.renameClaim(db, 't', c2, 'Cheesehead');
    expect((await rounds(db, 'L3')).current!.spots[D('AFC North')].claim!.buyer).toBe('Cheesehead');
    expect(await balance('rob')).toBe(70);
  });
});

describe('stream Suppy overlay data (Bailey, 7 Dec)', () => {
  it('gives flips per round, newest activity, winners moved up, and the pin', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    await E.addManualClaim(db, 't', { roundId: L2.id, division: D('AFC East'), buyer: 'Early' });
    await new Promise((r) => setTimeout(r, 20));
    await E.addManualClaim(db, 't', { roundId: L3.id, division: D('AFC East'), buyer: 'Later' });
    let d: any = await E.getDisplayState(db);
    const cur = (lvl: string) => d.levels.find((l: any) => l.level === lvl).rounds.find((r: any) => r.status === 'current');
    expect(cur('L3').flipsTotal).toBe(3);
    expect(cur('L3').lastActivity).toBeGreaterThan(cur('L2').lastActivity);
    expect(cur('L3').spots[D('AFC East')]).toMatchObject({ buyer: 'Later', winner: false });
    expect(cur('L3').spots[D('AFC East')].ageSec).toBeLessThan(5);
    expect(cur('L3').spots[D('AFC East')].buy).toEqual(expect.any(Number)); // a purchase: the overlay flashes the name
    expect(cur('L3').spots[D('AFC West')].buy).toBeNull();
    expect(d.suppyPin).toBeNull();
    await E.setSuppyPin(db, 't', 'L2');
    d = await E.getDisplayState(db);
    expect(d.suppyPin).toBe('L2');
    await expectUserError(E.setSuppyPin(db, 't', 'L9'), /Pick a level/);
    await E.setSuppyPin(db, 't', null);
    expect((await E.getState(db)).suppyPin).toBeNull();
  });
});

describe('screens flash winners moving up a level (Bailey, 17 Dec)', () => {
  it('lists each winner just moved up, with the level and division they got, one entry per card and level', async () => {
    await E.openRound(db, 't', 'L3', '1-1-2');
    await E.openRound(db, 't', 'L2', '1-1-1');
    await E.openRound(db, 't', 'L1', '3');
    const L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    const L1 = (await rounds(db, 'L1')).current!;
    for (const d of ['AFC East', 'NFC North', 'NFC West']) await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D(d) });
    await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L1.id, division: D('AFC West') });
    await fillRound(db, L3.id, 'buyer-');
    expect((await E.getDisplayState(db)).moveUps).toEqual([]);
    const pluck = async (name: string, level: string) => (await rounds(db, 'L3')).current!.plucks.find((p) => p.name === name && p.level === level)!.claimId;
    const dests: [string, [string, string][]][] = [
      ['AFC North', [['AFC East', 'L2']]],
      ['NFC South', [['NFC North', 'L2']]],
      ['AFC North', [['NFC West', 'L2'], ['AFC West', 'L1']]],
    ];
    for (let i = 0; i < 3; i++) {
      const { cardId } = await E.setCard(db, 't', { roundId: L3.id, cardNo: i + 1, division: D(dests[i][0]) });
      const ids: number[] = [];
      for (const [n, lv] of dests[i][1]) ids.push(await pluck(n, lv));
      await E.setCardDestinations(db, 't', cardId, ids);
    }
    // Nothing flashes on the flip itself: only when the round is finished and the winners really move.
    expect((await E.getDisplayState(db)).moveUps).toEqual([]);
    await E.completeRound(db, 't', L3.id);
    const m = (await E.getDisplayState(db)).moveUps.map(({ ageSec, key, ...x }) => { expect(ageSec).toBeLessThan(5); return x; });
    expect(m).toEqual([
      { buyer: 'buyer-1', from: 'L3', to: 'L2', toMain: false, cardNo: 1, divisions: ['AFC East'] },
      { buyer: 'buyer-6', from: 'L3', to: 'L2', toMain: false, cardNo: 2, divisions: ['NFC North'] },
      { buyer: 'buyer-1', from: 'L3', to: 'L2', toMain: false, cardNo: 3, divisions: ['NFC West'] },
      { buyer: 'buyer-1', from: 'L3', to: 'L1', toMain: true, cardNo: 3, divisions: ['AFC West'] },
    ]);
    // Moving up isn't a purchase, so it doesn't also play the purchase flash.
    const l2 = (await E.getDisplayState(db)).levels.find((l) => l.level === 'L2')!.rounds.find((r) => r.status === 'current')!;
    expect(l2.spots[D('AFC East')]).toMatchObject({ buyer: 'buyer-1', winner: true, buy: null });
    // A minute later they no longer flash.
    await db.query(`update claims set created_at = now() - interval '61 seconds' where kind = 'transfer'`);
    expect((await E.getDisplayState(db)).moveUps).toEqual([]);
  });
});
