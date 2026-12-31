import { Db, Tx, boardTx, audit } from './db.js';
import { DIVISIONS, defaultListingFormat } from './catalog.js';
import { TEAMS } from './teams.js';
import { getSuppyPrices, spotPrice, suppyPriceRows } from './sales.js';
import { parseFeederFormat, parseMainFormat, suggestFormat, UserError } from './format.js';
import { assignTeamTx, openTeams } from './boxbreak.js';

export const ALL_LEVELS = ['L3', 'L2', 'L1'] as const;
export type Actor = string;

export const normKey = (name: string) => String(name ?? '').trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ');
const cleanName = (name: string) => {
  const n = String(name ?? '').trim();
  if (!n) throw new UserError('Enter a buyer name.');
  if (n.length > 60) throw new UserError('Buyer name is too long.');
  return n;
};
const divName = (d: number) => DIVISIONS[d] ?? `Division ${d}`;
const checkDiv = (d: unknown) => {
  const n = Number(d);
  if (!Number.isInteger(n) || n < 0 || n > 7) throw new UserError('Pick a division.');
  return n;
};
const money = (v: unknown, allowZero = true) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) throw new UserError('Enter a valid dollar amount.');
  return Math.round(n * 100) / 100;
};

interface RoundRow { id: number; level: string; seq: number; status: string; format: string }

async function getLevels(tx: Tx): Promise<string[]> {
  const r = await tx.query('select levels from board where id = 1');
  return r.rows[0].levels;
}
async function getRound(tx: Tx, id: number): Promise<RoundRow> {
  const r = await tx.query('select id, level, seq, status, format from rounds where id = $1', [id]);
  if (!r.rows[0]) throw new UserError('That round no longer exists. Refresh the page.');
  return r.rows[0];
}
const isMainLevel = (levels: string[], level: string) => levels[levels.length - 1] === level;

async function spotHolder(tx: Tx, roundId: number, division: number) {
  const r = await tx.query(`select * from claims where round_id = $1 and division = $2 and status = 'active'`, [roundId, division]);
  return r.rows[0] ?? null;
}
async function firstFreeDivision(tx: Tx, roundId: number, exclude: number[] = []): Promise<number | null> {
  const r = await tx.query(`select division from claims where round_id = $1 and status = 'active'`, [roundId]);
  const taken = new Set<number>(r.rows.map((x) => x.division));
  for (let d = 0; d < 8; d++) if (!taken.has(d) && !exclude.includes(d)) return d;
  return null;
}
async function alert(tx: Tx, kind: string, message: string, refs: { round_id?: number; claim_id?: number; order_id?: string; line_id?: string } = {}) {
  await tx.query(
    'insert into alerts (kind, message, round_id, claim_id, order_id, line_id) values ($1,$2,$3,$4,$5,$6)',
    [kind, message, refs.round_id ?? null, refs.claim_id ?? null, refs.order_id ?? null, refs.line_id ?? null],
  );
}
function roundLabel(r: RoundRow) { return `${r.level} round ${r.seq}${r.status === 'next' ? ' (next)' : ''}`; }

// ---------------------------------------------------------------- board setup
export async function setLevels(db: Db, actor: Actor, levels: string[]) {
  return boardTx(db, async (tx) => {
    const valid = [['L3', 'L2', 'L1'], ['L2', 'L1'], ['L1']];
    if (!valid.some((v) => v.join() === levels.join())) throw new UserError('Choose 3 levels (L3, L2, L1), 2 levels (L2, L1) or 1 level (L1).');
    const open = await tx.query(`select count(*)::int n from rounds where status <> 'done'`);
    if (open.rows[0].n > 0) throw new UserError('Finish or clear all rounds before changing the number of levels.');
    await tx.query('update board set levels = $1 where id = 1', [levels]);
    await audit(tx, actor, 'set_levels', { levels });
  });
}

export async function openRound(db: Db, actor: Actor, level: string, format: string) {
  return boardTx(db, async (tx) => {
    const levels = await getLevels(tx);
    if (!levels.includes(level)) throw new UserError(`${level} isn't used in this suppy.`);
    const label = isMainLevel(levels, level) ? parseMainFormat(format).label : parseFeederFormat(format).label;
    const existing = await tx.query(`select status from rounds where level = $1 and status in ('current','next')`, [level]);
    const statuses = existing.rows.map((r) => r.status);
    if (statuses.includes('next')) throw new UserError(`${level} already has a next round. Finish the current round first.`);
    const status = statuses.includes('current') ? 'next' : 'current';
    const seq = (await tx.query('select coalesce(max(seq),0)+1 as s from rounds where level = $1', [level])).rows[0].s;
    const r = await tx.query('insert into rounds (level, seq, status, format) values ($1,$2,$3,$4) returning id', [level, seq, status, label]);
    await audit(tx, actor, 'open_round', { level, seq, status, format: label });
    return { roundId: r.rows[0].id as number, status };
  });
}

export async function setRoundFormat(db: Db, actor: Actor, roundId: number, format: string) {
  return boardTx(db, async (tx) => {
    const round = await getRound(tx, roundId);
    if (round.status === 'done') throw new UserError('That round is finished.');
    const levels = await getLevels(tx);
    const label = isMainLevel(levels, round.level) ? parseMainFormat(format).label : parseFeederFormat(format).label;
    const cards = await tx.query('select count(*)::int n from cards where round_id = $1 and division is not null', [roundId]);
    if (cards.rows[0].n > 0 && !isMainLevel(levels, round.level)) throw new UserError('Cards are already flipped for this round. Remove them before changing the format.');
    await tx.query('update rounds set format = $1 where id = $2', [label, roundId]);
    await audit(tx, actor, 'set_format', { roundId, format: label });
  });
}

// ---------------------------------------------------------------- claims
/** Off-platform and credit spots cost the listing price unless a different amount is typed. */
async function paidAmount(tx: Tx, payment: string, typed: unknown, round: RoundRow) {
  const amount = money(typed);
  if (amount !== null || payment === 'other') return amount;
  return spotPrice(await getSuppyPrices(tx), round.level, round.format);
}

export async function addManualClaim(db: Db, actor: Actor, p: { roundId: number; division: number; buyer: string; payment?: string; amount?: unknown; note?: string }) {
  return boardTx(db, async (tx) => {
    const round = await getRound(tx, p.roundId);
    if (round.status === 'done') throw new UserError('That round is finished.');
    const division = checkDiv(p.division);
    const buyer = cleanName(p.buyer);
    const payment = p.payment && ['credit', 'offplatform', 'other'].includes(p.payment) ? p.payment : 'other';
    const amount = await paidAmount(tx, payment, p.amount, round);
    const holder = await spotHolder(tx, round.id, division);
    if (holder) throw new UserError(`${divName(division)} is already taken by ${holder.buyer ?? 'a reservation'}.`);
    const r = await tx.query(
      `insert into claims (round_id, division, kind, buyer, payment, amount, note) values ($1,$2,'manual',$3,$4,$5,$6) returning id`,
      [round.id, division, buyer, payment, amount, p.note ?? null],
    );
    const claimId = r.rows[0].id as number;
    if (payment === 'credit' && amount) {
      await tx.query(
        `insert into credit_entries (buyer, buyer_key, amount, reason, note, claim_id) values ($1,$2,$3,'spent_spot',$4,$5)`,
        [buyer, normKey(buyer), -amount, `${round.level} ${divName(division)}`, claimId],
      );
    }
    await audit(tx, actor, 'manual_claim', { roundId: round.id, division, buyer, payment, amount });
    return { claimId };
  });
}

export async function reserveSpot(db: Db, actor: Actor, p: { sourceRoundId: number; targetRoundId: number; division: number }) {
  return boardTx(db, async (tx) => {
    const levels = await getLevels(tx);
    const source = await getRound(tx, p.sourceRoundId);
    const target = await getRound(tx, p.targetRoundId);
    const division = checkDiv(p.division);
    if (source.status === 'done' || target.status === 'done') throw new UserError('That round is finished.');
    if (isMainLevel(levels, source.level)) throw new UserError('Main winners do not move to another level.');
    if (levels.indexOf(target.level) <= levels.indexOf(source.level)) throw new UserError(`${source.level} winners can only move to a lower level.`);
    if (source.level === 'L2' && target.level !== 'L1') throw new UserError('L2 winners can only move to L1.');
    const holder = await spotHolder(tx, target.id, division);
    if (holder) throw new UserError(`${target.level} ${divName(division)} is already taken by ${holder.buyer ?? 'another reservation'}.`);
    const fmt = parseFeederFormat(source.format);
    const already = await tx.query(`select count(*)::int n from claims where source_round_id = $1 and kind = 'reserved' and status = 'active'`, [source.id]);
    if (already.rows[0].n >= fmt.totalAwards) throw new UserError(`${roundLabel(source)} (${source.format}) already has ${fmt.totalAwards} spot(s) plucked.`);
    const r = await tx.query(
      `insert into claims (round_id, division, kind, source_round_id) values ($1,$2,'reserved',$3) returning id`,
      [target.id, division, source.id],
    );
    await audit(tx, actor, 'pluck', { sourceRoundId: source.id, targetRoundId: target.id, division });
    return { claimId: r.rows[0].id as number };
  });
}

export async function removeClaim(db: Db, actor: Actor, claimId: number, reason = 'removed by operator') {
  return boardTx(db, async (tx) => {
    const c = (await tx.query('select * from claims where id = $1', [claimId])).rows[0];
    if (!c || !['active', 'bumped'].includes(c.status)) throw new UserError('That entry was already removed. Refresh the page.');
    const round = await getRound(tx, c.round_id);
    if (round.status === 'done') throw new UserError('That round is finished.');
    await tx.query(`update claims set status = 'removed', removed_at = now(), removed_reason = $2 where id = $1`, [claimId, reason]);
    await tx.query('delete from card_destinations where claim_id = $1', [claimId]);
    if (c.kind === 'manual' && c.payment === 'credit' && Number(c.amount) > 0) {
      await tx.query(
        `insert into credit_entries (buyer, buyer_key, amount, reason, note, claim_id) values ($1,$2,$3,'refund_spot',$4,$5)`,
        [c.buyer, normKey(c.buyer), Number(c.amount), `Removed from ${round.level} ${divName(c.division)}`, c.id],
      );
    }
    if (c.order_id) await tx.query(`update order_lines set result = 'removed', detail = $3 where order_id = $1 and line_id = $2`, [c.order_id, c.line_id, reason]);
    await audit(tx, actor, 'remove_claim', { claimId, reason, buyer: c.buyer, kind: c.kind });
  });
}

export async function moveClaim(db: Db, actor: Actor, claimId: number, newDivision: number) {
  return boardTx(db, async (tx) => {
    const c = (await tx.query('select * from claims where id = $1', [claimId])).rows[0];
    if (!c || !['active', 'bumped'].includes(c.status)) throw new UserError('That entry was removed. Refresh the page.');
    const division = checkDiv(newDivision);
    const round = await getRound(tx, c.round_id);
    if (round.status === 'done') throw new UserError('That round is finished.');
    const holder = await spotHolder(tx, c.round_id, division);
    if (holder && holder.id !== c.id) throw new UserError(`${divName(division)} is already taken by ${holder.buyer ?? 'a reservation'}.`);
    await tx.query(`update claims set division = $2, status = 'active', flag = null, stock_done = false where id = $1`, [claimId, division]);
    await audit(tx, actor, 'move_claim', { claimId, from: c.division, to: division });
  });
}

/** Change how a manual buyer paid (after the spot and stock are already secured). Credit is adjusted automatically. */
export async function setPayment(db: Db, actor: Actor, claimId: number, payment: string, amountIn: unknown) {
  return boardTx(db, async (tx) => {
    const c = (await tx.query('select * from claims where id = $1', [claimId])).rows[0];
    if (!c || c.status !== 'active') throw new UserError('That entry was removed. Refresh the page.');
    if (c.kind !== 'manual') throw new UserError('Only manual buyers can change payment type.');
    const pay = ['credit', 'offplatform', 'other'].includes(payment) ? payment : 'other';
    const round = await getRound(tx, c.round_id);
    const amount = await paidAmount(tx, pay, amountIn, round);
    const where = `${round.level} ${divName(c.division)}`;
    if (c.payment === 'credit' && Number(c.amount) > 0) {
      await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note, claim_id) values ($1,$2,$3,'refund_spot',$4,$5)`,
        [c.buyer, normKey(c.buyer), Number(c.amount), `Payment changed on ${where}`, c.id]);
    }
    if (pay === 'credit' && amount) {
      await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note, claim_id) values ($1,$2,$3,'spent_spot',$4,$5)`,
        [c.buyer, normKey(c.buyer), -amount, where, c.id]);
    }
    await tx.query('update claims set payment = $2, amount = $3 where id = $1', [claimId, pay, amount]);
    await audit(tx, actor, 'set_payment', { claimId, from: { payment: c.payment, amount: c.amount }, to: { payment: pay, amount } });
  });
}

/**
 * Fix a typo in a buyer typed by hand (e.g. "ROn" for "Rob"). If the spot was paid with credit,
 * the credit goes back to the old name and is taken from the new one. TikTok buyers keep their TikTok name.
 */
export async function renameClaim(db: Db, actor: Actor, claimId: number, buyerIn: string) {
  return boardTx(db, async (tx) => {
    const c = (await tx.query('select * from claims where id = $1 for update', [claimId])).rows[0];
    if (!c || c.status !== 'active') throw new UserError('That entry was removed. Refresh the page.');
    if (c.kind !== 'manual') throw new UserError(c.kind === 'tiktok' ? 'TikTok buyers keep the name from their order.' : 'Only names typed by hand can be fixed here.');
    const buyer = cleanName(buyerIn);
    if (buyer === c.buyer) return { changed: false };
    const round = await getRound(tx, c.round_id);
    const where = `${round.level} ${divName(c.division)}`;
    if (c.payment === 'credit' && Number(c.amount) > 0 && normKey(buyer) !== normKey(c.buyer)) {
      await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note, claim_id) values ($1,$2,$3,'refund_spot',$4,$5)`,
        [c.buyer, normKey(c.buyer), Number(c.amount), `Name fixed to ${buyer} on ${where}`, c.id]);
      await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note, claim_id) values ($1,$2,$3,'spent_spot',$4,$5)`,
        [buyer, normKey(buyer), -Number(c.amount), where, c.id]);
    }
    await tx.query('update claims set buyer = $2 where id = $1', [claimId, buyer]);
    await audit(tx, actor, 'rename_claim', { claimId, from: c.buyer, to: buyer });
    return { changed: true };
  });
}

/** Show the "who has what" roster on the stream ('teams' / 'divisions'), or hide it (null). */
export async function setRosterShow(db: Db, actor: Actor, show: unknown) {
  return boardTx(db, async (tx) => {
    const v = show === 'teams' || show === 'divisions' ? show : null;
    await tx.query('update board set roster_show = $1 where id = 1', [v]);
    await audit(tx, actor, 'roster_overlay', { show: v });
  });
}

/** Pin the stream's Suppy overlay to one level, or null to let it follow the level being sold. */
export async function setSuppyPin(db: Db, actor: Actor, level: unknown) {
  return boardTx(db, async (tx) => {
    const levels = await getLevels(tx);
    const pin = level === null || level === undefined || level === '' ? null : String(level);
    if (pin !== null && !levels.includes(pin)) throw new UserError('Pick a level.');
    await tx.query('update board set suppy_pin = $1 where id = 1', [pin]);
    await audit(tx, actor, 'suppy_overlay_pin', { pin });
  });
}

export async function setStockDone(db: Db, actor: Actor, claimId: number, done: boolean) {
  return boardTx(db, async (tx) => {
    await tx.query('update claims set stock_done = $2 where id = $1', [claimId, !!done]);
    await audit(tx, actor, 'stock_done', { claimId, done: !!done });
  });
}

export async function clearFlag(db: Db, actor: Actor, claimId: number) {
  return boardTx(db, async (tx) => {
    await tx.query('update claims set flag = null where id = $1', [claimId]);
    await audit(tx, actor, 'clear_flag', { claimId });
  });
}

// ---------------------------------------------------------------- TikTok placement
export interface PaidLine {
  orderId: string; lineId: string; skuId: string; productId: string; level: string; division: number;
  buyer: string; buyerRef: string | null;
}
export type PlaceResult = 'placed' | 'duplicate' | 'matched_manual' | 'placed_displaced' | 'conflict' | 'no_round';

/**
 * Places one paid TikTok line. Rules (Bailey, B10): the shop order wins a spot.
 * A manual buyer or pluck on that spot is moved to the first open division and flagged;
 * a spot already held by another TikTok buyer or a moved winner is never overwritten.
 */
export async function placeTikTokLine(tx: Tx, line: PaidLine): Promise<{ result: PlaceResult; claimId: number | null; detail: string }> {
  const dup = await tx.query('select id from claims where order_id = $1 and line_id = $2', [line.orderId, line.lineId]);
  if (dup.rows[0]) return { result: 'duplicate', claimId: dup.rows[0].id, detail: 'already placed' };

  const levels = await getLevels(tx);
  if (!levels.includes(line.level)) {
    await alert(tx, 'unplaced', `TikTok order from ${line.buyer} for ${line.level} ${divName(line.division)} — ${line.level} isn't used in this suppy. Place it by hand.`, { order_id: line.orderId, line_id: line.lineId });
    return { result: 'no_round', claimId: null, detail: 'level not in use' };
  }
  const rounds = (await tx.query(`select id, level, seq, status, format from rounds where level = $1 and status in ('current','next') order by status = 'next'`, [line.level])).rows as RoundRow[];

  // Same person already typed in by hand (operator was faster than the order): attach, don't duplicate.
  for (const r of rounds) {
    const h = await spotHolder(tx, r.id, line.division);
    if (h && h.kind === 'manual' && !h.order_id && normKey(h.buyer) === normKey(line.buyer)) {
      await tx.query(`update claims set kind = 'tiktok', order_id = $2, line_id = $3, buyer_ref = $4, buyer = $5, payment = null, amount = null where id = $1`, [h.id, line.orderId, line.lineId, line.buyerRef, line.buyer]);
      return { result: 'matched_manual', claimId: h.id, detail: `matched manual entry in ${roundLabel(r)}` };
    }
  }

  const target = rounds.find((r) => r.status === 'next') ?? rounds.find((r) => r.status === 'current');
  if (!target) {
    await alert(tx, 'unplaced', `TikTok order from ${line.buyer} for ${line.level} ${divName(line.division)}, but ${line.level} has no open round. Open a round, then place it from the alerts list.`, { order_id: line.orderId, line_id: line.lineId });
    return { result: 'no_round', claimId: null, detail: 'no open round' };
  }

  const holder = await spotHolder(tx, target.id, line.division);
  if (holder && (holder.kind === 'tiktok' || holder.kind === 'transfer')) {
    await alert(tx, 'conflict', `Possible oversell: ${target.level} ${divName(line.division)} already belongs to ${holder.buyer}. TikTok buyer ${line.buyer} was NOT placed. Place them in another division or refund.`, { round_id: target.id, order_id: line.orderId, line_id: line.lineId });
    return { result: 'conflict', claimId: null, detail: `spot held by ${holder.buyer}` };
  }

  let result: PlaceResult = 'placed';
  let detail = `placed in ${roundLabel(target)}`;
  if (holder) {
    const free = await firstFreeDivision(tx, target.id, [line.division]);
    const who = holder.kind === 'reserved' ? `the pluck for ${await sourceLabel(tx, holder.source_round_id)}` : holder.buyer;
    if (free !== null) {
      await tx.query(`update claims set division = $2, flag = $3, stock_done = false where id = $1`, [holder.id, free,
        `Moved from ${divName(line.division)}: TikTok buyer ${line.buyer} bought it`]);
      await alert(tx, 'moved', `TikTok buyer ${line.buyer} bought ${target.level} ${divName(line.division)}. ${who} was moved to ${divName(free)}. Remove ${divName(free)} stock in Seller Center, and confirm with them.`, { round_id: target.id, claim_id: holder.id });
      detail = `placed; moved ${who} to ${divName(free)}`;
    } else {
      await tx.query(`update claims set status = 'bumped', flag = $2 where id = $1`, [holder.id, `Bumped from ${divName(line.division)} by TikTok buyer ${line.buyer}; no open division left`]);
      await alert(tx, 'bumped', `TikTok buyer ${line.buyer} bought ${target.level} ${divName(line.division)}. ${who} had nowhere to go: find them a spot in another round or refund.`, { round_id: target.id, claim_id: holder.id });
      detail = `placed; bumped ${who}`;
    }
    result = 'placed_displaced';
  }
  const ins = await tx.query(
    `insert into claims (round_id, division, kind, buyer, buyer_ref, order_id, line_id, stock_done) values ($1,$2,'tiktok',$3,$4,$5,$6,true) returning id`,
    [target.id, line.division, line.buyer, line.buyerRef, line.orderId, line.lineId],
  );
  return { result, claimId: ins.rows[0].id, detail };
}

async function sourceLabel(tx: Tx, roundId: number | null) {
  if (!roundId) return 'a pluck';
  const r = await getRound(tx, roundId);
  return `${roundLabel(r)} winners`;
}

/** Operator places an order line that could not be placed automatically. */
export async function placeUnplacedLine(db: Db, actor: Actor, p: { orderId: string; lineId: string; roundId: number; division: number }) {
  return boardTx(db, async (tx) => {
    const ol = (await tx.query('select * from order_lines where order_id = $1 and line_id = $2', [p.orderId, p.lineId])).rows[0];
    if (!ol) throw new UserError('Order not found.');
    const dup = await tx.query('select id from claims where order_id = $1 and line_id = $2', [p.orderId, p.lineId]);
    if (dup.rows[0]) throw new UserError('This order is already placed.');
    const round = await getRound(tx, p.roundId);
    if (round.status === 'done') throw new UserError('That round is finished.');
    const division = checkDiv(p.division);
    const holder = await spotHolder(tx, round.id, division);
    if (holder) throw new UserError(`${divName(division)} is already taken.`);
    const ins = await tx.query(
      `insert into claims (round_id, division, kind, buyer, buyer_ref, order_id, line_id, flag) values ($1,$2,'tiktok',$3,$4,$5,$6,$7) returning id`,
      [round.id, division, ol.buyer, ol.buyer_ref, p.orderId, p.lineId, 'Placed by hand from alerts — check stock'],
    );
    await tx.query(`update order_lines set result = 'placed_by_operator', claim_id = $3 where order_id = $1 and line_id = $2`, [p.orderId, p.lineId, ins.rows[0].id]);
    await tx.query(`update alerts set resolved_at = now() where order_id = $1 and line_id = $2 and resolved_at is null`, [p.orderId, p.lineId]);
    await audit(tx, actor, 'place_unplaced', p);
  });
}

// ---------------------------------------------------------------- flips & completion
/**
 * Record a flipped card. On Main, credit is what the winner gets; team (optional) is one of the open teams on the
 * Teams board that the winner takes instead, paid with that credit when Main is finished. team: undefined keeps
 * the card's current pick, '' or null goes back to credit.
 */
export async function setCard(db: Db, actor: Actor, p: { roundId: number; cardNo: number; division: number | null; credit?: unknown; team?: unknown }) {
  return boardTx(db, async (tx) => {
    const round = await getRound(tx, p.roundId);
    if (round.status !== 'current') throw new UserError('Cards can only be flipped for the current round.');
    const levels = await getLevels(tx);
    const main = isMainLevel(levels, round.level);
    const max = main ? parseMainFormat(round.format).winners : parseFeederFormat(round.format).cardAwards.length;
    const cardNo = Number(p.cardNo);
    if (!Number.isInteger(cardNo) || cardNo < 1 || cardNo > max) throw new UserError(`This round has ${max} card(s).`);
    const awards = main ? 0 : parseFeederFormat(round.format).cardAwards[cardNo - 1];
    const division = p.division === null || p.division === undefined || (p.division as unknown) === '' ? null : checkDiv(p.division);
    const credit = main ? money(p.credit) : null;
    let team: string | null = null;
    const setTeam = main && p.team !== undefined;
    if (setTeam && p.team !== null && p.team !== '') {
      const abbr = String(p.team).toUpperCase();
      const name = TEAMS.find((x) => x.abbr === abbr)?.name;
      if (!name) throw new UserError('Pick a team.');
      const t = ((await openTeams(tx)) ?? []).find((x) => x.abbr === abbr);
      if (!t) throw new UserError(`The ${name} are already taken. Pick another team.`);
      if (t.price === null) throw new UserError(`The ${name} have no price. Pick the team listing on the Teams tab first.`);
      const other = (await tx.query('select card_no from cards where round_id = $1 and card_no <> $2 and team = $3', [round.id, cardNo, abbr])).rows[0];
      if (other) throw new UserError(`Card ${other.card_no} already picked the ${name}.`);
      team = abbr;
    }
    const r = await tx.query(
      `insert into cards (round_id, card_no, division, awards, credit, team) values ($1,$2,$3,$4,$5,$6)
       on conflict (round_id, card_no) do update set division = excluded.division, awards = excluded.awards, credit = excluded.credit,
         team = case when $7 then excluded.team else cards.team end returning id`,
      [round.id, cardNo, division, awards, credit, team, setTeam],
    );
    const cardId = r.rows[0].id as number;
    // Auto-assign destinations: the winner takes the next unused plucked spots, top to bottom (Bailey, 5 Dec).
    if (!main && division !== null) {
      const have = (await tx.query('select count(*)::int n from card_destinations where card_id = $1', [cardId])).rows[0].n;
      if (have < awards) {
        const free = (await tx.query(
          `select c.id from claims c join rounds t on t.id = c.round_id
           where c.kind = 'reserved' and c.status = 'active' and c.source_round_id = $1
             and not exists (select 1 from card_destinations d where d.claim_id = c.id)
           order by (t.status = 'next'), array_position($2::text[], t.level), c.division limit $3`,
          [round.id, levels, awards - have],
        )).rows;
        for (const f of free) await tx.query('insert into card_destinations (card_id, claim_id) values ($1,$2)', [cardId, f.id]);
      }
    }
    await audit(tx, actor, 'set_card', { roundId: round.id, cardNo, division, credit, ...(setTeam ? { team } : {}) });
    return { cardId };
  });
}

export async function setCardDestinations(db: Db, actor: Actor, cardId: number, claimIds: number[]) {
  return boardTx(db, async (tx) => {
    const card = (await tx.query('select * from cards where id = $1', [cardId])).rows[0];
    if (!card) throw new UserError('Card not found. Refresh the page.');
    const round = await getRound(tx, card.round_id);
    if (round.status !== 'current') throw new UserError('That round is finished.');
    if (claimIds.length > card.awards) throw new UserError(`Card ${card.card_no} awards ${card.awards} spot(s).`);
    for (const id of claimIds) {
      const c = (await tx.query('select * from claims where id = $1', [id])).rows[0];
      if (!c || c.status !== 'active' || c.kind !== 'reserved' || c.source_round_id !== round.id) throw new UserError('Pick one of the spots plucked for this round.');
    }
    await tx.query('delete from card_destinations where card_id = $1', [cardId]);
    for (const id of claimIds) {
      await tx.query('delete from card_destinations where claim_id = $1', [id]);
      await tx.query('insert into card_destinations (card_id, claim_id) values ($1,$2)', [cardId, id]);
    }
    await audit(tx, actor, 'set_destinations', { cardId, claimIds });
  });
}

/** Finish the current round: move winners, record credit, archive, promote the next round. */
export async function completeRound(db: Db, actor: Actor, roundId: number) {
  return boardTx(db, async (tx) => {
    const round = await getRound(tx, roundId);
    if (round.status !== 'current') throw new UserError('Only the current round can be finished.');
    const levels = await getLevels(tx);
    const main = isMainLevel(levels, round.level);
    const claims = (await tx.query(`select * from claims where round_id = $1 and status = 'active'`, [round.id])).rows;
    const byDiv = new Map<number, any>(claims.map((c) => [c.division, c]));
    const missing = DIVISIONS.map((_, d) => d).filter((d) => !byDiv.has(d) || byDiv.get(d).kind === 'reserved');
    if (missing.length) throw new UserError(`Not finished: ${missing.map(divName).join(', ')} ${missing.length === 1 ? 'has' : 'have'} no buyer yet.`);
    const cards = (await tx.query('select * from cards where round_id = $1 order by card_no', [round.id])).rows;
    const need = main ? parseMainFormat(round.format).winners : parseFeederFormat(round.format).cardAwards.length;
    const flipped = cards.filter((c) => c.division !== null);
    if (flipped.length < need) throw new UserError(`Flip all ${need} card(s) first (${flipped.length} done).`);

    const summary: string[] = [];
    for (const card of flipped.slice(0, need)) {
      const owner = byDiv.get(card.division);
      await tx.query('update cards set winner = $2 where id = $1', [card.id, owner.buyer]);
      if (main) {
        if (card.credit && Number(card.credit) > 0) {
          await tx.query(
            `insert into credit_entries (buyer, buyer_key, amount, reason, note, card_id) values ($1,$2,$3,'main_win',$4,$5)`,
            [owner.buyer, normKey(owner.buyer), Number(card.credit), `Main round ${round.seq} card ${card.card_no} (${divName(card.division)})`, card.id],
          );
        }
        if (card.team) {
          // The winner takes a team instead: the credit just earned (plus any they already had) pays for it.
          const name = TEAMS.find((t) => t.abbr === card.team)?.name ?? card.team;
          let r: Awaited<ReturnType<typeof assignTeamTx>>;
          try {
            r = await assignTeamTx(tx, actor, { team: card.team, buyer: owner.buyer, how: 'suppy' });
          } catch (e: any) {
            if (e?.name === 'UserError') throw new UserError(`Card ${card.card_no} (${owner.buyer}): ${e.message} Pick another team or "Credit" on that card.`);
            throw e;
          }
          summary.push(`${owner.buyer} won card ${card.card_no}: takes the ${name}` +
            (r.due > 0 ? ` (owes $${r.due.toFixed(2)})` : r.leftover ? ` ($${r.leftover.toFixed(2)} credit left)` : ''));
          continue;
        }
        summary.push(`${owner.buyer} won card ${card.card_no}${card.credit ? ` ($${card.credit} credit)` : ''}`);
        continue;
      }
      const dests = (await tx.query(
        `select c.* from card_destinations cd join claims c on c.id = cd.claim_id where cd.card_id = $1 and c.status = 'active' and c.kind = 'reserved'`,
        [card.id],
      )).rows;
      if (dests.length !== card.awards) throw new UserError(`Card ${card.card_no} (${divName(card.division)}) needs ${card.awards} destination(s) picked.`);
      for (const d of dests) {
        await tx.query(`update claims set status = 'consumed' where id = $1`, [d.id]);
        await tx.query(
          `insert into claims (round_id, division, kind, buyer, buyer_ref, source_round_id, source_card_id, stock_done) values ($1,$2,'transfer',$3,$4,$5,$6,true)`,
          [d.round_id, d.division, owner.buyer, owner.buyer_ref, round.id, card.id],
        );
        const tr = await getRound(tx, d.round_id);
        summary.push(`${owner.buyer} → ${tr.level} ${divName(d.division)}`);
      }
    }
    await tx.query(`update rounds set status = 'done', completed_at = now() where id = $1`, [round.id]);
    await tx.query(`update rounds set status = 'current' where level = $1 and status = 'next'`, [round.level]);
    await audit(tx, actor, 'complete_round', { roundId: round.id, level: round.level, seq: round.seq, summary });
    return { summary };
  });
}

/** End of night: archive every open round. History is kept. */
export async function clearAll(db: Db, actor: Actor) {
  return boardTx(db, async (tx) => {
    const open = (await tx.query(`select id from rounds where status <> 'done'`)).rows.map((r) => r.id);
    await tx.query(`update claims set status = 'removed', removed_at = now(), removed_reason = 'clear all' where status in ('active','bumped') and kind = 'reserved'`);
    await tx.query(`update rounds set status = 'done', cleared = true, completed_at = now() where status <> 'done'`);
    await tx.query(`update alerts set resolved_at = now() where resolved_at is null`);
    await audit(tx, actor, 'clear_all', { rounds: open });
  });
}

/**
 * Remove a round opened (or restocked) by mistake. Only when nobody bought a spot in it and no card
 * is flipped: plucks inside it and plucks made for its winners are released. If it was the current
 * round, the next round (if any) becomes current. History is kept (status done, cleared).
 */
export async function removeRound(db: Db, actor: Actor, roundId: number) {
  return boardTx(db, async (tx) => {
    const round = await getRound(tx, roundId);
    if (round.status === 'done') throw new UserError('That round is already finished.');
    const buyers = (await tx.query(`select division, buyer, kind from claims where round_id = $1 and status in ('active','bumped') and kind <> 'reserved'`, [round.id])).rows;
    if (buyers.length) throw new UserError(`${roundLabel(round)} has buyers (${buyers.map((b) => `${divName(b.division)}: ${b.buyer}`).join(', ')}). Remove them first, or finish the round.`);
    const flipped = (await tx.query(`select count(*)::int n from cards where round_id = $1 and division is not null`, [round.id])).rows[0].n;
    if (flipped) throw new UserError(`${roundLabel(round)} has flipped cards. Remove them first.`);
    const released = await tx.query(
      `update claims set status = 'removed', removed_at = now(), removed_reason = 'round removed'
       where status in ('active','bumped') and kind = 'reserved' and (round_id = $1 or source_round_id = $1) returning id`, [round.id]);
    await tx.query(`update rounds set status = 'done', cleared = true, completed_at = now() where id = $1`, [round.id]);
    if (round.status === 'current') await tx.query(`update rounds set status = 'current' where level = $1 and status = 'next'`, [round.level]);
    await audit(tx, actor, 'remove_round', { roundId: round.id, level: round.level, seq: round.seq, status: round.status, released: released.rowCount });
    return { level: round.level, seq: round.seq, released: released.rowCount ?? 0 };
  });
}

export async function resolveAlert(db: Db, actor: Actor, alertId: number) {
  return boardTx(db, async (tx) => {
    await tx.query('update alerts set resolved_at = now() where id = $1', [alertId]);
    await audit(tx, actor, 'resolve_alert', { alertId });
  });
}

// ---------------------------------------------------------------- credit
export async function adjustCredit(db: Db, actor: Actor, p: { buyer: string; amount: unknown; direction: 'add' | 'spend'; reason?: string; note?: string }) {
  return boardTx(db, async (tx) => {
    const buyer = cleanName(p.buyer);
    const amount = money(p.amount, false);
    if (!amount) throw new UserError('Enter an amount.');
    const reason = p.direction === 'add' ? (['main_win', 'helmet_buyback', 'adjustment'].includes(p.reason ?? '') ? p.reason! : 'adjustment') : 'spent_other';
    await tx.query(
      `insert into credit_entries (buyer, buyer_key, amount, reason, note) values ($1,$2,$3,$4,$5)`,
      [buyer, normKey(buyer), p.direction === 'add' ? amount : -amount, reason, p.note ?? null],
    );
    await audit(tx, actor, 'credit', { buyer, amount, direction: p.direction, reason });
  });
}

/**
 * End of the night: set every open balance to $0 so the Credit screen starts over.
 * Nothing is deleted: each balance gets a "cleared" entry that offsets it, so the history still shows what was there.
 */
export async function clearAllCredit(db: Db, actor: Actor, p: { confirm?: unknown }) {
  if (p.confirm !== 'CLEAR') throw new UserError('Type CLEAR to confirm.');
  return boardTx(db, async (tx) => {
    const open = (await tx.query(`select max(buyer) as buyer, buyer_key, sum(amount)::numeric(10,2) as balance from credit_entries group by buyer_key having sum(amount) <> 0`)).rows;
    for (const o of open) {
      await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note) values ($1,$2,$3,'cleared',$4)`,
        [o.buyer, o.buyer_key, -Number(o.balance), `Cleared at end of night (was $${Number(o.balance).toFixed(2)})`]);
    }
    const total = open.reduce((n: number, o: any) => n + Number(o.balance), 0);
    await audit(tx, actor, 'credit_clear_all', { buyers: open.map((o: any) => ({ buyer: o.buyer, balance: Number(o.balance) })), total });
    return { cleared: open.length, total: Math.round(total * 100) / 100 };
  });
}

export async function creditHistory(db: Db, buyer: string) {
  const r = await db.query('select id, buyer, amount, reason, note, created_at from credit_entries where buyer_key = $1 order by id desc limit 100', [normKey(buyer)]);
  return r.rows;
}

// ---------------------------------------------------------------- settings
export async function setTikTokMode(db: Db, actor: Actor, mode: 'off' | 'live' | 'rehearsal') {
  return boardTx(db, async (tx) => {
    if (!['off', 'live', 'rehearsal'].includes(mode)) throw new UserError('Unknown mode.');
    const cur = (await tx.query('select tiktok_mode from board where id = 1')).rows[0].tiktok_mode;
    if (cur !== mode && mode !== 'off') {
      // Starting a watch: only orders paid from now on are placed (minus 2 minutes of grace).
      await tx.query(`update board set tiktok_mode = $1, watch_since = now() - interval '2 minutes', poll_cursor = null, poll_failures = 0, poll_last_error = null where id = 1`, [mode]);
    } else {
      await tx.query('update board set tiktok_mode = $1 where id = 1', [mode]);
    }
    await audit(tx, actor, 'tiktok_mode', { mode });
  });
}

export async function setAutoPull(db: Db, actor: Actor, on: boolean) {
  return boardTx(db, async (tx) => {
    await tx.query('update board set auto_pull = $1 where id = 1', [!!on]);
    if (on) await tx.query('update claims set stock_next_try = null, stock_attempts = 0 where stock_done = false');
    await audit(tx, actor, 'auto_pull', { on: !!on });
  });
}

export async function setWatchSince(db: Db, actor: Actor, isoTime: string) {
  return boardTx(db, async (tx) => {
    const t = new Date(isoTime);
    if (Number.isNaN(t.getTime())) throw new UserError('Invalid time.');
    await tx.query('update board set watch_since = $1, poll_cursor = null where id = 1', [t]);
    await audit(tx, actor, 'watch_since', { isoTime });
  });
}

// ---------------------------------------------------------------- read model
export async function getState(db: Db) {
  const board = (await db.query('select suppy_prices, suppy_price_notes, levels, tiktok_mode, auto_pull, watch_since, poll_last_ok_at, poll_last_error, poll_last_error_at, poll_failures, version, suppy_pin, roster_show from board where id = 1')).rows[0];
  const rounds = (await db.query(`select id, level, seq, status, format, restock from rounds where status in ('current','next') order by level, status`)).rows;
  const roundIds = rounds.map((r) => r.id);
  const claims = roundIds.length ? (await db.query(`select * from claims where round_id = any($1) and status in ('active','bumped') order by id`, [roundIds])).rows : [];
  const pluckClaims = roundIds.length ? (await db.query(
    `select c.*, r.level as target_level, r.seq as target_seq, r.status as target_status from claims c join rounds r on r.id = c.round_id
     where c.kind = 'reserved' and c.status = 'active' and c.source_round_id = any($1) order by c.id`, [roundIds])).rows : [];
  const cards = roundIds.length ? (await db.query('select * from cards where round_id = any($1) order by card_no', [roundIds])).rows : [];
  const dests = cards.length ? (await db.query('select * from card_destinations where card_id = any($1)', [cards.map((c) => c.id)])).rows : [];
  const roundById = new Map(rounds.map((r) => [r.id, r]));
  const levels: string[] = board.levels;

  const view = levels.map((level) => {
    const main = isMainLevel(levels, level);
    const lr = rounds.filter((r) => r.level === level).map((r) => {
      const spots = DIVISIONS.map((name, d) => {
        const c = claims.find((x) => x.round_id === r.id && x.division === d && x.status === 'active');
        let label = null as string | null;
        if (c?.kind === 'reserved') {
          const src = roundById.get(c.source_round_id);
          label = src ? `Reserved for ${src.level}${src.status === 'next' ? ' next' : ''} winner` : 'Reserved';
        }
        return {
          division: d, name,
          claim: c ? {
            id: c.id, kind: c.kind, buyer: c.buyer, payment: c.payment, amount: c.amount, flag: c.flag,
            stockDone: c.stock_done, stockError: c.stock_error, label, fromTikTok: !!c.order_id, sourceRoundId: c.source_round_id,
            forNext: c.kind === 'reserved' && roundById.get(c.source_round_id)?.status === 'next',
            createdAt: c.created_at,
          } : null,
        };
      });
      const parsed = main ? null : (() => { try { return parseFeederFormat(r.format); } catch { return null; } })();
      const rcards = cards.filter((c) => c.round_id === r.id).map((c) => ({
        id: c.id, cardNo: c.card_no, division: c.division, awards: c.awards, credit: c.credit, team: c.team ?? null,
        winner: c.division !== null ? (claims.find((x) => x.round_id === r.id && x.division === c.division && x.status === 'active' && x.kind !== 'reserved')?.buyer ?? null) : null,
        destinations: dests.filter((d) => d.card_id === c.id).map((d) => d.claim_id),
      }));
      const plucks = pluckClaims.filter((p) => p.source_round_id === r.id).map((p) => ({
        claimId: p.id, level: p.target_level, round: p.target_status, division: p.division, name: DIVISIONS[p.division],
      }));
      const filled = spots.filter((s) => s.claim && s.claim.kind !== 'reserved').length;
      return {
        id: r.id, level: r.level, seq: r.seq, status: r.status, format: r.format, main, restock: r.restock ?? null, restockListing: defaultListingFormat(r.level, r.format), price: spotPrice(board.suppy_prices ?? {}, r.level, r.format),
        cardsNeeded: main ? Number(r.format) : parsed?.cardAwards.length ?? 0,
        cardAwards: parsed?.cardAwards ?? [], awardsNeeded: parsed?.totalAwards ?? 0,
        spots, cards: rcards, plucks, filled, reserved: spots.filter((s) => s.claim?.kind === 'reserved').length,
        bumped: claims.filter((x) => x.round_id === r.id && x.status === 'bumped').map((x) => ({ id: x.id, buyer: x.buyer, flag: x.flag })),
      };
    });
    // Format planner: free spots in the next level down (current round) for the next feeder round.
    let suggestion: string | null = null;
    const downIdx = levels.indexOf(level) + 1;
    if (!main && downIdx < levels.length) {
      const down = lr.length ? rounds.find((r) => r.level === levels[downIdx] && r.status === 'current') : null;
      if (down) {
        const free = DIVISIONS.filter((_, d) => !claims.find((x) => x.round_id === down.id && x.division === d && x.status === 'active')).length;
        suggestion = suggestFormat(free);
      }
    }
    return { level, main, rounds: lr, suggestion };
  });

  const alerts = (await db.query('select id, kind, message, round_id, claim_id, order_id, line_id, created_at from alerts where resolved_at is null order by id desc limit 50')).rows;
  const orders = (await db.query('select order_id, line_id, buyer, sku_id, order_status, result, detail, last_seen from order_lines order by last_seen desc limit 40')).rows;
  const credits = (await db.query(`select max(buyer) as buyer, buyer_key, sum(amount)::numeric(10,2) as balance, max(created_at) as last from credit_entries group by buyer_key having sum(amount) <> 0 order by max(created_at) desc limit 200`)).rows;
  // Names seen in the last 90 days, newest spelling first: the buyer boxes suggest these so a TikTok
  // username can be picked instead of typed (and credit lines up with the right person).
  const names = (await db.query(
    `select distinct on (k) name from (
       select buyer as name, lower(regexp_replace(regexp_replace(btrim(buyer), '^@', ''), '\s+', ' ', 'g')) as k, at from (
         select buyer, created_at as at from credit_entries
         union all select buyer, last_seen from order_lines where buyer is not null
         union all select buyer, created_at from claims where buyer is not null
         union all select buyer, created_at from team_sales
       ) x where btrim(coalesce(buyer, '')) <> '' and at > now() - interval '90 days'
     ) y order by k, at desc limit 1000`)).rows.map((r: any) => String(r.name).trim());
  // How long paid TikTok buyers took to reach the board tonight (payment → first seen), to see if auto-fill keeps up.
  const lag = (await db.query(`select count(*)::int as n,
       percentile_cont(0.5) within group (order by secs) as median, max(secs) as worst
     from (select extract(epoch from coalesce(c.created_at, ol.first_seen)) - ol.paid_time as secs
           from order_lines ol left join claims c on c.id = ol.claim_id
           where ol.paid_time > 0 and ol.last_seen > now() - interval '12 hours' and ol.result like 'placed%') x
     where secs >= 0 and secs < 3600`)).rows[0];
  return {
    version: Number(board.version),
    levels, view, alerts, orders, credits, names,
    // Open teams a Main winner can take instead of credit (null when there is no team break tonight).
    openTeams: await openTeams(db),
    suppyPin: board.suppy_pin ?? null,
    suppyPrices: suppyPriceRows(board.suppy_prices ?? {}),
    suppyPriceNotes: board.suppy_price_notes ?? [],
    rosterShow: board.roster_show ?? null,
    tiktok: {
      mode: board.tiktok_mode, autoPull: board.auto_pull, watchSince: board.watch_since, lastOkAt: board.poll_last_ok_at,
      lastError: board.poll_last_error, lastErrorAt: board.poll_last_error_at, failures: board.poll_failures,
      lag: lag.n ? { count: lag.n, medianSec: Math.round(Number(lag.median)), worstSec: Math.round(Number(lag.worst)) } : null,
    },
  };
}

/** Read-only view for display pages: no ids that allow actions, no order data. */
export async function getDisplayState(db: Db) {
  const s = await getState(db);
  // Remaining teams in the multi-box pick-your-team break (only once that board is in use).
  const b = (await db.query(`select team_listing is not null as listed from board where id = 1`)).rows[0];
  const taken = new Set((await db.query(`select team from team_sales where status = 'active' and board = 'teams'`)).rows.map((r) => r.team));
  const teamsLeft = b.listed || taken.size ? TEAMS.filter((t) => !taken.has(t.abbr)).map((t) => t.name) : null;
  const pb = (await db.query(`select suppy_pin, roster_show, team_listing->>'title' as tt, division_listing->>'title' as dt from board where id = 1`)).rows[0];
  const pin = pb?.suppy_pin ?? null;
  // "Who has what" roster: every team / division and its owner (names only, like the spots above).
  const owners = (await db.query(`select board, team, buyer, kind from team_sales where status = 'active' order by id`)).rows;
  const makeRoster = (kind: 'teams' | 'divisions') => ({
    board: kind,
    title: (kind === 'teams' ? pb?.tt : pb?.dt) ?? null,
    items: kind === 'teams'
      ? TEAMS.map((t) => { const o = owners.find((x) => x.board === 'teams' && x.team === t.abbr); return { name: t.name, group: t.division, buyer: o?.buyer ?? null, suppy: o?.kind === 'suppy' }; })
      : DIVISIONS.map((dv) => { const o = owners.find((x) => x.board === 'divisions' && x.team === dv); return { name: dv, group: dv.slice(0, 3), buyer: o?.buyer ?? null, suppy: o?.kind === 'suppy', teams: TEAMS.filter((t) => t.division === dv).map((t) => t.name) }; }),
  });
  const roster = pb?.roster_show === 'teams' || pb?.roster_show === 'divisions' ? makeRoster(pb.roster_show) : null;
  const rosterPreview = { teams: makeRoster('teams'), divisions: makeRoster('divisions') };
  const roundIds = s.view.flatMap((l) => l.rounds.filter((r) => r.status === 'current').map((r) => r.id));
  const cardTimes = roundIds.length ? (await db.query(`select round_id, max(created_at) as t from cards where round_id = any($1) and division is not null group by round_id`, [roundIds])).rows : [];
  const now = Date.now();
  const flipsTotal = (main: boolean, format: string) => { try { return main ? parseMainFormat(format).winners : parseFeederFormat(format).cardAwards.length; } catch { return 0; } };
  // Divisional break board (only once it is in use): who has each division. Names only, like the spots above.
  const dl = (await db.query(`select division_listing is not null as listed from board where id = 1`)).rows[0];
  const divOwners = new Map<string, string>((await db.query(`select team, buyer from team_sales where status = 'active' and board = 'divisions'`)).rows.map((r) => [r.team, r.buyer]));
  const divisionals = dl.listed || divOwners.size
    ? DIVISIONS.map((name) => ({ name, buyer: divOwners.get(name) ?? null, teams: TEAMS.filter((t) => t.division === name).map((t) => t.name) }))
    : null;
  // Winners who just moved up a level (round finished in the last minute), one entry per flipped card,
  // so the screens can flash the name and the division they got (Bailey, 17 Dec).
  const mainLevels = new Set(s.view.filter((l) => l.main).map((l) => l.level));
  const moved = (await db.query(
    `select c.buyer, c.division, c.source_card_id, c.created_at, t.level as to_level, src.level as from_level, k.card_no
       from claims c join rounds t on t.id = c.round_id join rounds src on src.id = c.source_round_id
       left join cards k on k.id = c.source_card_id
      where c.kind = 'transfer' and c.status = 'active' and c.created_at > now() - interval '60 seconds'
      order by k.card_no nulls last, t.level desc, c.division`,
  )).rows;
  const moveUps: { key: string; buyer: string; from: string; to: string; toMain: boolean; cardNo: number | null; divisions: string[]; ageSec: number }[] = [];
  for (const m of moved) {
    const key = `${m.source_card_id ?? m.buyer}:${m.to_level}`;
    const hit = moveUps.find((x) => x.key === key);
    if (hit) { hit.divisions.push(DIVISIONS[m.division]); continue; }
    moveUps.push({
      key, buyer: m.buyer, from: m.from_level, to: m.to_level, toMain: mainLevels.has(m.to_level), cardNo: m.card_no ?? null,
      divisions: [DIVISIONS[m.division]], ageSec: Math.max(0, Math.round((now - new Date(m.created_at).getTime()) / 1000)),
    });
  }
  return {
    version: s.version,
    moveUps,
    teamsLeft,
    divisionals,
    suppyPin: pin,
    roster,
    rosterPreview,
    levels: s.view.map((l) => ({
      level: l.level, main: l.main,
      rounds: l.rounds.map((r) => ({
        level: r.level, seq: r.seq, status: r.status, format: r.format, filled: r.filled,
        flipsTotal: flipsTotal(l.main, r.format),
        // newest buyer / winner / flip in this round, for the overlay to follow the level being sold
        lastActivity: Math.max(0, ...r.spots.map((sp) => (sp.claim?.createdAt ? new Date(sp.claim.createdAt).getTime() : 0)),
          ...cardTimes.filter((c) => c.round_id === r.id).map((c) => new Date(c.t).getTime())),
        spots: r.spots.map((sp) => ({
          name: sp.name, buyer: sp.claim?.kind === 'reserved' ? null : sp.claim?.buyer ?? null, reserved: sp.claim?.kind === 'reserved', reservedNext: !!sp.claim?.forNext,
          winner: sp.claim?.kind === 'transfer',
          // Set only for a bought spot (TikTok or by hand, not a winner moving up): stays the same if the buyer is moved
          // or renamed, so the overlay flashes each purchase once (Bailey, 29 Dec).
          buy: sp.claim?.kind === 'tiktok' || sp.claim?.kind === 'manual' ? sp.claim.id : null,
          ageSec: sp.claim?.createdAt ? Math.max(0, Math.round((now - new Date(sp.claim.createdAt).getTime()) / 1000)) : null,
        })),
        cards: r.cards.map((c) => ({ cardNo: c.cardNo, division: c.division === null ? null : DIVISIONS[c.division], winner: c.winner })),
      })),
    })),
  };
}
