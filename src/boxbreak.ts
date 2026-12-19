import { randomInt } from 'node:crypto';
import type { Db, Tx } from './db.js';
import { boardTx, audit } from './db.js';
import { UserError } from './format.js';
import { normKey } from './engine.js';
import { TEAMS, TEAM_BY_ABBR, matchTeam } from './teams.js';
import { LISTINGS, WAREHOUSE_ID, DIVISIONS } from './catalog.js';
import type { TikTokClient } from './tiktok/client.js';

/** Two boards share this code: 'teams' (multi-box pick-your-team) and 'divisions' (divisional helmet breaks). */
export type BoardKind = 'teams' | 'divisions';
export const BOARD_KINDS: BoardKind[] = ['teams', 'divisions'];
const kindOf = (k: unknown): BoardKind => (k === 'divisions' ? 'divisions' : 'teams');
const listingCol = (k: BoardKind) => (k === 'divisions' ? 'division_listing' : 'team_listing');
/** The items on a board: 32 team codes, or the 8 division names. */
export const ITEMS: Record<BoardKind, string[]> = { teams: TEAMS.map((t) => t.abbr), divisions: [...DIVISIONS] };
const itemLabel = (k: BoardKind, code: string) => (k === 'divisions' ? code : teamLabel(code));
const itemShort = (k: BoardKind, code: string) => (k === 'divisions' ? code : TEAM_BY_ABBR.get(code)?.name ?? code);

/** Which division a TikTok variant name refers to ("AFC East", "afc-east", "AFC EAST DIVISION"…). Never guesses. */
export function matchDivision(variantName: string): string | null {
  const w = String(variantName ?? '').toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ');
  const conf = ['afc', 'nfc'].filter((c) => w.includes(c));
  const dir = ['east', 'north', 'south', 'west'].filter((d) => w.includes(d));
  if (conf.length !== 1 || dir.length !== 1) return null;
  return DIVISIONS.find((d) => d.toLowerCase() === `${conf[0]} ${dir[0]}`) ?? null;
}

/** Giveaway (helmet raffle) entries per spot. Bailey, 6 Dec 2026. Divisional breaks earn no entries. */
export const ENTRY_WEIGHTS: Record<string, number> = { L3: 1, L2: 3, L1: 10, TEAM: 20 };

export interface TeamListingTeam { abbr: string; skuId: string; variant: string; price: number | null } // abbr = team code or division name
export interface TeamListing {
  productId: string; title: string; mode: 'live' | 'rehearsal'; warehouseId: string; readAt: string;
  teams: TeamListingTeam[]; problems: string[];
}

const cleanName = (name: unknown) => {
  const n = String(name ?? '').trim();
  if (!n) throw new UserError('Enter a buyer name.');
  if (n.length > 60) throw new UserError('Buyer name is too long.');
  return n;
};
const money = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new UserError('Enter a valid dollar amount.');
  return Math.round(n * 100) / 100;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const teamLabel = (abbr: string) => { const t = TEAM_BY_ABBR.get(abbr); return t ? `${t.city} ${t.name}` : abbr; };
const checkItem = (k: BoardKind, code: unknown) => {
  const raw = String(code ?? '');
  const a = k === 'teams' ? raw.toUpperCase() : DIVISIONS.find((d) => d.toLowerCase() === raw.toLowerCase());
  if (!a || !ITEMS[k].includes(a)) throw new UserError(k === 'teams' ? 'Pick a team.' : 'Pick a division.');
  return a;
};

// ---------------------------------------------------------------- listing (read-only from TikTok)
const skuPrice = (s: any): number | null => {
  const p = s?.price ?? {};
  for (const v of [p.sale_price, p.tax_exclusive_price, p.original_price, p.amount]) {
    const n = Number(v);
    if (v !== undefined && v !== null && v !== '' && Number.isFinite(n)) return r2(n);
  }
  return null;
};
const variantName = (s: any) => (s?.sales_attributes ?? []).map((a: any) => a?.value_name ?? '').join(' ').trim() || String(s?.seller_sku ?? '');

/** Shop listings that could be a box-break team listing (everything except the five suppy listings). */
export async function searchTeamListings(client: TikTokClient) {
  const suppy = new Set(LISTINGS.map((l) => l.productId));
  const out: { productId: string; title: string; skus: number }[] = [];
  let token = '';
  for (let page = 0; page < 5; page++) {
    const q: Record<string, string> = { page_size: '100' };
    if (token) q.page_token = token;
    const d = await client.request('POST', '/product/202309/products/search', q, { status: 'ACTIVATE' });
    for (const p of d?.products ?? []) {
      if (suppy.has(String(p.id))) continue;
      out.push({ productId: String(p.id), title: String(p.title ?? p.id), skus: (p.skus ?? []).length });
    }
    token = d?.next_page_token ?? '';
    if (!token) break;
  }
  return out;
}

/** Reads a product from TikTok and works out which SKU is which team, with its price. Changes nothing. */
export async function readTeamListing(client: TikTokClient, productIdIn: string, mode: 'live' | 'rehearsal', kind: BoardKind = 'teams'): Promise<TeamListing> {
  const productId = String(productIdIn ?? '').match(/\d{10,25}/)?.[0];
  if (!productId) throw new UserError('Pick a listing, or paste its product ID or Seller Center link.');
  if (LISTINGS.some((l) => l.productId === productId)) throw new UserError(`That is one of the suppy listings, not a ${kind === 'teams' ? 'team' : 'divisional'} listing.`);
  const p = await client.getProduct(productId);
  const skus: any[] = p?.skus ?? [];
  const problems: string[] = [];
  const teams: TeamListingTeam[] = [];
  const seen = new Map<string, string>();
  let warehouseId = '';
  for (const s of skus) {
    const name = variantName(s);
    warehouseId ||= String((s.inventory ?? [])[0]?.warehouse_id ?? '');
    const code = kind === 'teams' ? matchTeam(name)?.abbr ?? null : matchDivision(name);
    if (!code) { problems.push(`The variant "${name}" doesn't match exactly one ${kind === 'teams' ? 'team' : 'division'}.`); continue; }
    if (seen.has(code)) { problems.push(`${itemShort(kind, code)} appears twice ("${seen.get(code)}" and "${name}").`); continue; }
    seen.set(code, name);
    const price = skuPrice(s);
    if (price === null) problems.push(`${itemShort(kind, code)} has no price.`);
    teams.push({ abbr: code, skuId: String(s.id), variant: name, price });
  }
  if (!skus.length) problems.push('This listing has no variants.');
  const missing = ITEMS[kind].filter((c) => !seen.has(c));
  if (skus.length && missing.length) problems.push(`Not in this listing: ${missing.map((c) => itemShort(kind, c)).join(', ')}.`);
  teams.sort((a, b) => ITEMS[kind].indexOf(a.abbr) - ITEMS[kind].indexOf(b.abbr));
  return { productId, title: String(p?.title ?? productId), mode, warehouseId: warehouseId || WAREHOUSE_ID, readAt: new Date().toISOString(), teams, problems };
}

export async function setTeamListing(db: Db, actor: string, listing: TeamListing, kindIn: BoardKind = 'teams') {
  const kind = kindOf(kindIn);
  return boardTx(db, async (tx) => {
    if (listing.problems.some((p) => /appears twice/.test(p))) throw new UserError(`Two variants look like the same ${kind === 'teams' ? 'team' : 'division'}. Fix the listing names in Seller Center, then read it again.`);
    const other = await listingOf(tx, kind === 'teams' ? 'divisions' : 'teams');
    if (other?.productId === listing.productId) throw new UserError(`That listing is already used on the ${kind === 'teams' ? 'Divisionals' : 'Teams'} tab.`);
    await tx.query(`update board set ${listingCol(kind)} = $1 where id = 1`, [JSON.stringify(listing)]);
    // Items already on the board pick up their SKU so the stock can be pulled.
    for (const t of listing.teams) {
      await tx.query(`update team_sales set sku_id = $2, product_id = $3, stock_done = (kind = 'tiktok') where status = 'active' and board = $4 and team = $1 and sku_id is null`, [t.abbr, t.skuId, listing.productId, kind]);
    }
    await audit(tx, actor, 'team_listing', { kind, productId: listing.productId, title: listing.title, mode: listing.mode, teams: listing.teams.length, problems: listing.problems.length });
  });
}

export async function clearTeamListing(db: Db, actor: string, kindIn: BoardKind = 'teams') {
  const kind = kindOf(kindIn);
  return boardTx(db, async (tx) => {
    await tx.query(`update board set ${listingCol(kind)} = null where id = 1`);
    await audit(tx, actor, 'team_listing_cleared', { kind });
  });
}

export async function listingOf(tx: Tx | Db, kind: BoardKind = 'teams'): Promise<TeamListing | null> {
  return (await tx.query(`select ${listingCol(kind)} as l from board where id = 1`)).rows[0]?.l ?? null;
}
async function creditBalance(tx: Tx, buyer: string) {
  return Number((await tx.query('select coalesce(sum(amount),0) as b from credit_entries where buyer_key = $1', [normKey(buyer)])).rows[0].b);
}

// ---------------------------------------------------------------- team board
/**
 * Give a team to a buyer. how = 'suppy' (Main winner using their credit) or 'bought' (outright, off TikTok).
 * Credit is used up to the team price; the rest is shown as money due. Never replaces an owner.
 */
export async function assignTeam(db: Db, actor: string, p: { team: string; buyer: string; how: 'suppy' | 'bought'; payment?: string; price?: unknown; kind?: BoardKind }) {
  return boardTx(db, async (tx) => assignTeamTx(tx, actor, p));
}

/** assignTeam inside a transaction the caller already holds (finishing Main gives out the teams its winners picked). */
export async function assignTeamTx(tx: Tx, actor: string, p: { team: string; buyer: string; how: 'suppy' | 'bought'; payment?: string; price?: unknown; kind?: BoardKind }) {
  const kind = kindOf(p.kind);
  const team = checkItem(kind, p.team);
  const buyer = cleanName(p.buyer);
  const holder = (await tx.query(`select buyer from team_sales where board = $2 and team = $1 and status = 'active'`, [team, kind])).rows[0];
  if (holder) throw new UserError(kind === 'teams' ? `The ${teamLabel(team)} already belong to ${holder.buyer}.` : `${team} already belongs to ${holder.buyer}.`);
  const listing = await listingOf(tx, kind);
  const lt = listing?.teams.find((t) => t.abbr === team) ?? null;
  const price = money(p.price) ?? lt?.price ?? null;
  if (price === null) throw new UserError(`Enter the ${kind === 'teams' ? 'team' : 'division'} price.`);
  const suppy = p.how === 'suppy';
  const payment = suppy ? 'credit' : (['credit', 'offplatform', 'other'].includes(String(p.payment)) ? String(p.payment) : 'other');
  let used = 0;
  let balance = 0;
  if (payment === 'credit') {
    balance = await creditBalance(tx, buyer);
    used = r2(Math.max(0, Math.min(balance, price)));
  }
  const due = payment === 'credit' ? r2(price - used) : 0;
  const ins = await tx.query(
    `insert into team_sales (team, buyer, kind, payment, price, credit_used, due, sku_id, product_id, stock_done, board)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [team, buyer, suppy ? 'suppy' : 'manual', payment, price, used, due, lt?.skuId ?? null, lt ? listing!.productId : null, !lt, kind],
  );
  const id = ins.rows[0].id as number;
  if (used > 0) {
    await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note) values ($1,$2,$3,'spent_team',$4)`,
      [buyer, normKey(buyer), -used, `${itemLabel(kind, team)} (${kind === 'teams' ? 'team' : 'divisional'} ${id})`]);
  }
  await audit(tx, actor, 'assign_team', { kind, team, buyer, how: suppy ? 'suppy' : 'bought', payment, price, used, due });
  return { id, price, creditUsed: used, due, leftover: payment === 'credit' ? r2(balance - used) : null };
}

/** Teams still open on the Teams board, with their listing price: what a Main winner can pick instead of credit. */
export async function openTeams(db: Db | Tx): Promise<{ abbr: string; name: string; price: number | null }[] | null> {
  const listing = await listingOf(db, 'teams');
  const taken = new Set((await db.query(`select team from team_sales where status = 'active' and board = 'teams'`)).rows.map((r) => r.team));
  if (!listing && !taken.size) return null; // no team break tonight
  return TEAMS.filter((t) => !taken.has(t.abbr)).map((t) => ({ abbr: t.abbr, name: t.name, price: listing?.teams.find((x) => x.abbr === t.abbr)?.price ?? null }));
}

/**
 * Change how a team (or division) given out by hand is paid, after it was reserved.
 * how: 'suppy' (Main/suppy credit), 'credit' (bought outright with credit), 'offplatform', 'other'.
 * Credit that was used goes back first, then credit is taken again if the new way uses it; the owner never changes.
 * Paid TikTok orders are left alone.
 */
export async function setTeamPayment(db: Db, actor: string, id: number, p: { how: string; price?: unknown }) {
  return boardTx(db, async (tx) => {
    const s = (await tx.query('select * from team_sales where id = $1 for update', [id])).rows[0];
    if (!s || s.status !== 'active') throw new UserError('That team was already cleared. Refresh the page.');
    if (s.kind === 'tiktok') throw new UserError('This one was paid on TikTok. Clear it first if the order was cancelled.');
    const how = String(p.how);
    if (!['suppy', 'credit', 'offplatform', 'other'].includes(how)) throw new UserError('Pick how they paid.');
    const kind = kindOf(s.board);
    const label = `${itemLabel(kind, s.team)} (${kind === 'teams' ? 'team' : 'divisional'} ${id})`;
    const price = money(p.price) ?? (s.price === null ? null : Number(s.price));
    if (price === null) throw new UserError('Enter the price.');
    const oldUsed = Number(s.credit_used);
    if (oldUsed > 0) {
      await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note) values ($1,$2,$3,'refund_team',$4)`,
        [s.buyer, normKey(s.buyer), oldUsed, `${label} payment changed`]);
    }
    const payment = how === 'suppy' ? 'credit' : how;
    let used = 0, balance = 0;
    if (payment === 'credit') {
      balance = await creditBalance(tx, s.buyer);
      used = r2(Math.max(0, Math.min(balance, price)));
      if (used > 0) {
        await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note) values ($1,$2,$3,'spent_team',$4)`,
          [s.buyer, normKey(s.buyer), -used, label]);
      }
    }
    const due = payment === 'credit' ? r2(price - used) : 0;
    await tx.query(`update team_sales set kind = $2, payment = $3, price = $4, credit_used = $5, due = $6 where id = $1`,
      [id, how === 'suppy' ? 'suppy' : 'manual', payment, price, used, due]);
    await audit(tx, actor, 'team_payment', { id, team: s.team, buyer: s.buyer, from: { kind: s.kind, payment: s.payment, price: s.price, used: oldUsed }, to: { how, price, used, due } });
    return { id, price, creditUsed: used, due, leftover: payment === 'credit' ? r2(balance - used) : null };
  });
}

export async function removeTeam(db: Db, actor: string, id: number) {
  return boardTx(db, async (tx) => {
    const s = (await tx.query('select * from team_sales where id = $1', [id])).rows[0];
    if (!s || s.status !== 'active') throw new UserError('That team was already cleared. Refresh the page.');
    await tx.query(`update team_sales set status = 'removed', removed_at = now() where id = $1`, [id]);
    if (Number(s.credit_used) > 0) {
      await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note) values ($1,$2,$3,'refund_team',$4)`,
        [s.buyer, normKey(s.buyer), Number(s.credit_used), `${itemLabel(kindOf(s.board), s.team)} removed (${s.board === 'divisions' ? 'divisional' : 'team'} ${id})`]);
    }
    if (s.order_id) await tx.query(`update order_lines set result = 'removed', detail = 'team removed by operator' where order_id = $1 and line_id = $2`, [s.order_id, s.line_id]);
    await audit(tx, actor, 'remove_team', { id, team: s.team, buyer: s.buyer });
  });
}

export async function setHits(db: Db, actor: string, id: number, hits: unknown) {
  return boardTx(db, async (tx) => {
    // Never cut hits off silently (a cut could drop a run or color tag from the last hit).
    const text = String(hits ?? '').trim();
    if (text.length > 2000) throw new UserError('That is too many hits for one team (over 2000 letters). Nothing was saved.');
    const r = await tx.query(`update team_sales set hits = $2 where id = $1 and status in ('active','archived') returning id`, [id, text || null]);
    if (!r.rows[0]) throw new UserError('That team was cleared. Refresh the page.');
    await audit(tx, actor, 'team_hits', { id });
  });
}

export async function clearTeamFlag(db: Db, actor: string, id: number) {
  return boardTx(db, async (tx) => {
    await tx.query('update team_sales set flag = null where id = $1', [id]);
    await audit(tx, actor, 'team_clear_flag', { id });
  });
}

/** Start the next box break: the current team owners are kept in history, the board is emptied. */
export async function newBoxBreak(db: Db, actor: string, kindIn: BoardKind = 'teams') {
  const kind = kindOf(kindIn);
  return boardTx(db, async (tx) => {
    const r = await tx.query(`update team_sales set status = 'archived', archived_at = now() where status = 'active' and board = $1 returning id`, [kind]);
    await audit(tx, actor, 'new_box_break', { kind, archived: r.rowCount });
  });
}

/** A paid TikTok line for the team listing. Same rules as the suppy: never overwrite an owner. */
export async function placeTikTokTeamLine(tx: Tx, line: { orderId: string; lineId: string; skuId: string; productId: string; buyer: string; price: number | null }, kindIn: BoardKind = 'teams') {
  const kind = kindOf(kindIn);
  const word = kind === 'teams' ? 'team' : 'divisional';
  const tab = kind === 'teams' ? 'Teams' : 'Divisionals';
  const dup = await tx.query('select id from team_sales where order_id = $1 and line_id = $2', [line.orderId, line.lineId]);
  if (dup.rows[0]) return { result: 'duplicate', detail: 'already placed' };
  const listing = await listingOf(tx, kind);
  const lt = listing?.productId === line.productId ? listing.teams.find((t) => t.skuId === line.skuId) : undefined;
  if (!lt) {
    await tx.query(`insert into alerts (kind, message, order_id, line_id) values ('review', $1, $2, $3)`,
      [`TikTok ${word} order from ${line.buyer}: this variant isn't matched to a ${kind === 'teams' ? 'team' : 'division'}. Add it on the ${tab} tab by hand.`, line.orderId, line.lineId]);
    return { result: 'unknown_sku', detail: `${word} variant not matched` };
  }
  const price = line.price ?? lt.price;
  const holder = (await tx.query(`select * from team_sales where board = $2 and team = $1 and status = 'active'`, [lt.abbr, kind])).rows[0];
  if (holder && holder.kind !== 'tiktok' && !holder.order_id && normKey(holder.buyer) === normKey(line.buyer)) {
    // Bailey typed them in before the order arrived: attach the order instead of duplicating.
    if (Number(holder.credit_used) > 0) {
      await tx.query(`insert into credit_entries (buyer, buyer_key, amount, reason, note) values ($1,$2,$3,'refund_team',$4)`,
        [holder.buyer, normKey(holder.buyer), Number(holder.credit_used), `${itemLabel(kind, lt.abbr)} paid on TikTok (${word} ${holder.id})`]);
    }
    await tx.query(`update team_sales set kind = 'tiktok', payment = null, credit_used = 0, due = 0, order_id = $2, line_id = $3, buyer = $4, price = $5, stock_done = true where id = $1`,
      [holder.id, line.orderId, line.lineId, line.buyer, price]);
    return { result: 'matched_manual', detail: `matched ${itemLabel(kind, lt.abbr)}` };
  }
  if (holder) {
    await tx.query(`insert into alerts (kind, message, order_id, line_id) values ('conflict', $1, $2, $3)`,
      [kind === 'teams'
        ? `Possible oversell: the ${teamLabel(lt.abbr)} already belong to ${holder.buyer}. TikTok buyer ${line.buyer} was NOT given the team. Give them another team or refund.`
        : `Possible oversell: divisional ${lt.abbr} already belongs to ${holder.buyer}. TikTok buyer ${line.buyer} was NOT given the division. Give them another division or refund.`, line.orderId, line.lineId]);
    return { result: 'conflict', detail: `team held by ${holder.buyer}` };
  }
  await tx.query(
    `insert into team_sales (team, buyer, kind, price, order_id, line_id, sku_id, product_id, stock_done, board) values ($1,$2,'tiktok',$3,$4,$5,$6,$7,true,$8)`,
    [lt.abbr, line.buyer, price, line.orderId, line.lineId, line.skuId, line.productId, kind],
  );
  return { result: 'placed', detail: `${word} ${lt.abbr}` };
}

export async function flagCancelledTeam(tx: Tx, orderId: string, lineId: string, buyer: string) {
  const s = (await tx.query(`select * from team_sales where order_id = $1 and line_id = $2 and status = 'active'`, [orderId, lineId])).rows[0];
  if (!s) return;
  const k = kindOf(s.board);
  await tx.query('update team_sales set flag = $2 where id = $1', [s.id, `TikTok order cancelled — clear this ${k === 'teams' ? 'team' : 'division'}?`]);
  await tx.query(`insert into alerts (kind, message, order_id, line_id) values ('cancelled', $1, $2, $3)`,
    [`TikTok ${k === 'teams' ? 'team' : 'divisional'} order from ${buyer} (${itemLabel(k, s.team)}) was cancelled. Clear it on the ${k === 'teams' ? 'Teams' : 'Divisionals'} tab if it should reopen.`, orderId, lineId]);
}

// ---------------------------------------------------------------- giveaway
export interface EntryRow { key: string; name: string; l3: number; l2: number; l1: number; teams: number; adjust: number; total: number }

export async function computeEntries(db: Db | Tx): Promise<{ since: string; rows: EntryRow[]; total: number }> {
  const since = (await db.query('select giveaway_since from board where id = 1')).rows[0].giveaway_since;
  const rows = new Map<string, EntryRow>();
  const row = (name: string) => {
    const key = normKey(name);
    let r = rows.get(key);
    if (!r) { r = { key, name: String(name).trim(), l3: 0, l2: 0, l1: 0, teams: 0, adjust: 0, total: 0 }; rows.set(key, r); }
    return r;
  };
  // Spots bought in the suppy (TikTok, credit, off-platform). Moving up a level (transfer) earns nothing.
  const spots = (await db.query(
    `select c.buyer, r.level from claims c join rounds r on r.id = c.round_id
     where c.kind in ('tiktok','manual') and c.status = 'active' and c.buyer is not null and c.created_at >= $1 order by c.id`, [since])).rows;
  for (const s of spots) {
    const r = row(s.buyer);
    if (s.level === 'L3') r.l3++; else if (s.level === 'L2') r.l2++; else if (s.level === 'L1') r.l1++;
  }
  // Teams bought outright (TikTok or by hand). Teams won with Main credit earn nothing extra.
  const teams = (await db.query(
    `select buyer from team_sales where board = 'teams' and kind in ('tiktok','manual') and status in ('active','archived') and created_at >= $1 order by id`, [since])).rows;
  for (const t of teams) row(t.buyer).teams++;
  const adj = (await db.query('select buyer, entries from giveaway_adjustments where created_at >= $1 order by id', [since])).rows;
  for (const a of adj) row(a.buyer).adjust += Number(a.entries);
  let total = 0;
  for (const r of rows.values()) {
    r.total = Math.max(0, r.l3 * ENTRY_WEIGHTS.L3 + r.l2 * ENTRY_WEIGHTS.L2 + r.l1 * ENTRY_WEIGHTS.L1 + r.teams * ENTRY_WEIGHTS.TEAM + r.adjust);
    total += r.total;
  }
  const list = [...rows.values()].filter((r) => r.total > 0 || r.adjust !== 0).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { since: new Date(since).toISOString(), rows: list, total };
}

export async function adjustEntries(db: Db, actor: string, p: { buyer: string; entries: unknown; note?: string }) {
  return boardTx(db, async (tx) => {
    const buyer = cleanName(p.buyer);
    const n = Number(p.entries);
    if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 1000) throw new UserError('Enter a whole number of entries, like 5 or -2.');
    await tx.query('insert into giveaway_adjustments (buyer, buyer_key, entries, note) values ($1,$2,$3,$4)', [buyer, normKey(buyer), n, p.note ?? null]);
    await audit(tx, actor, 'giveaway_adjust', { buyer, entries: n });
  });
}

export async function startNewCount(db: Db, actor: string) {
  return boardTx(db, async (tx) => {
    await tx.query('update board set giveaway_since = now() where id = 1');
    await audit(tx, actor, 'giveaway_new_count', {});
  });
}

/** One fair weighted draw: each entry is one ticket. The list it used is saved with the result. */
export async function drawWinner(db: Db, actor: string, p: { excludePrevious?: boolean } = {}) {
  return boardTx(db, async (tx) => {
    const { rows, since } = await computeEntries(tx);
    let pool = rows.filter((r) => r.total > 0);
    if (p.excludePrevious !== false) {
      const prev = new Set((await tx.query('select winner_key from giveaway_draws where created_at >= $1', [since])).rows.map((x) => x.winner_key));
      pool = pool.filter((r) => !prev.has(r.key));
    }
    const total = pool.reduce((s, r) => s + r.total, 0);
    if (!total) throw new UserError('Nobody has entries to draw from yet.');
    let ticket = randomInt(total);
    const ticketNo = ticket + 1;
    let winner = pool[0];
    for (const r of pool) { if (ticket < r.total) { winner = r; break; } ticket -= r.total; }
    const snapshot = pool.map((r) => ({ name: r.name, entries: r.total }));
    const ins = await tx.query(
      'insert into giveaway_draws (winner, winner_key, winner_entries, total_entries, snapshot) values ($1,$2,$3,$4,$5) returning id, created_at',
      [winner.name, winner.key, winner.total, total, JSON.stringify({ ticket: ticketNo, pool: snapshot })],
    );
    await audit(tx, actor, 'giveaway_draw', { winner: winner.name, entries: winner.total, total, ticket: ticketNo });
    return { id: ins.rows[0].id, winner: winner.name, winnerEntries: winner.total, total, ticket: ticketNo, pool: snapshot };
  });
}

// ---------------------------------------------------------------- overlay settings
export const DEFAULT_OVERLAY_URL = 'https://bucks-breaks-overlay-default-rtdb.firebaseio.com/boards/bucks-breaks-main/teamBreakSold';
export const DEFAULT_DIV_OVERLAY_URL = 'https://bucks-breaks-overlay-default-rtdb.firebaseio.com/boards/bucks-breaks-main/sold';
const overlayCols = (k: BoardKind) => k === 'divisions'
  ? { on: 'div_overlay_on', url: 'div_overlay_url', ok: 'div_overlay_last_ok_at', err: 'div_overlay_error', def: DEFAULT_DIV_OVERLAY_URL }
  : { on: 'overlay_on', url: 'overlay_url', ok: 'overlay_last_ok_at', err: 'overlay_error', def: DEFAULT_OVERLAY_URL };
export { overlayCols };
export function checkOverlayUrl(url: string, allowLocal = false) {
  const u = String(url ?? '').trim().replace(/\.json$/, '').replace(/\/+$/, '');
  if (/^https:\/\/[a-z0-9-]+\.(firebaseio\.com|[a-z0-9-]+\.firebasedatabase\.app)\/[A-Za-z0-9_\-/]+$/.test(u)) return u;
  if (allowLocal && /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_\-/]+$/.test(u)) return u;
  throw new UserError('That isn\'t a Firebase database address.');
}
export async function setOverlay(db: Db, actor: string, p: { on: boolean; url?: string; kind?: BoardKind }, allowLocal = false) {
  const kind = kindOf(p.kind);
  const c = overlayCols(kind);
  return boardTx(db, async (tx) => {
    const cur = (await tx.query(`select ${c.url} as u from board where id = 1`)).rows[0].u;
    const url = p.url !== undefined && p.url !== '' ? checkOverlayUrl(p.url, allowLocal) : (cur ?? c.def);
    await tx.query(`update board set ${c.on} = $1, ${c.url} = $2, ${c.err} = null where id = 1`, [!!p.on, url]);
    await audit(tx, actor, 'overlay', { kind, on: !!p.on, url });
  });
}

// ---------------------------------------------------------------- read model
function saleView(s: any) {
  return s ? {
    id: s.id, buyer: s.buyer, kind: s.kind, payment: s.payment, price: s.price === null ? null : Number(s.price),
    creditUsed: Number(s.credit_used), due: Number(s.due), hits: s.hits, flag: s.flag, stockDone: s.stock_done, stockError: s.stock_error, fromTikTok: !!s.order_id, runId: s.run_id ?? null,
  } : null;
}
function listingView(listing: TeamListing | null, activeMode: string) {
  return listing ? { productId: listing.productId, title: listing.title, mode: listing.mode, readAt: listing.readAt, problems: listing.problems, count: listing.teams.length, activeMode } : null;
}
function overlayView(b: any, k: BoardKind) {
  const c = overlayCols(k);
  return { on: b[c.on], url: b[c.url] ?? c.def, lastOkAt: b[c.ok], error: b[c.err] };
}

/** Done ripping the last break: take it off the tab. Owners and hits stay in history, the run log and the giveaway count. */
export async function closeLastBreak(db: Db, actor: string, kindIn: BoardKind = 'teams') {
  const kind = kindOf(kindIn);
  return boardTx(db, async (tx) => {
    const r = await tx.query(`update team_sales set last_break_done = true where board = $1 and status = 'archived' and not last_break_done returning id`, [kind]);
    await audit(tx, actor, 'last_break_done', { kind, rows: r.rowCount });
  });
}

/** The break before the current one (still being ripped while the next one sells): its owners, for hits and the hits card. */
async function lastBreak(db: Db, kind: BoardKind) {
  const rows = (await db.query(
    `select * from team_sales where board = $1 and status = 'archived'
       and archived_at = (select max(archived_at) from team_sales where board = $1 and status = 'archived') and not last_break_done order by id`, [kind])).rows;
  if (!rows.length) return null;
  const items = kind === 'teams'
    ? rows.map((x) => { const t = TEAM_BY_ABBR.get(x.team); return { abbr: x.team, name: t?.name ?? x.team, city: t?.city ?? '', division: t?.division ?? '', sale: saleView(x) }; })
    : rows.map((x) => ({ abbr: x.team, name: x.team, division: x.team, teams: TEAMS.filter((t) => t.division === x.team).map((t) => t.name), sale: saleView(x) }));
  return { endedAt: new Date(rows[0].archived_at).toISOString(), items };
}

export async function getBoxState(db: Db) {
  const b = (await db.query('select * from board where id = 1')).rows[0];
  const listing: TeamListing | null = b.team_listing;
  const dlisting: TeamListing | null = b.division_listing;
  const all = (await db.query(`select * from team_sales where status = 'active' order by id`)).rows;
  const sales = all.filter((x) => x.board === 'teams');
  const dsales = all.filter((x) => x.board === 'divisions');
  const divisions = DIVISIONS.map((d) => {
    const lt = dlisting?.teams.find((x) => x.abbr === d);
    return { abbr: d, name: d, division: d, teams: TEAMS.filter((t) => t.division === d).map((t) => t.name), price: lt?.price ?? null, inListing: !!lt, sale: saleView(dsales.find((x) => x.team === d)) };
  });
  const teams = TEAMS.map((t) => {
    const s = sales.find((x) => x.team === t.abbr);
    const lt = listing?.teams.find((x) => x.abbr === t.abbr);
    return {
      abbr: t.abbr, name: t.name, city: t.city, division: t.division, price: lt?.price ?? null, inListing: !!lt,
      sale: s ? {
        id: s.id, buyer: s.buyer, kind: s.kind, payment: s.payment, price: s.price === null ? null : Number(s.price),
        creditUsed: Number(s.credit_used), due: Number(s.due), hits: s.hits, flag: s.flag, stockDone: s.stock_done, stockError: s.stock_error, fromTikTok: !!s.order_id, runId: s.run_id ?? null,
      } : null,
    };
  });
  const entries = await computeEntries(db);
  const draws = (await db.query('select id, winner, winner_entries, total_entries, created_at from giveaway_draws where created_at >= $1 order by id desc limit 20', [entries.since])).rows;
  return {
    listing: listingView(listing, b.tiktok_mode),
    teams,
    overlay: overlayView(b, 'teams'),
    restock: b.box_restock?.teams ?? null,
    prev: await lastBreak(db, 'teams'),
    div: { listing: listingView(dlisting, b.tiktok_mode), items: divisions, overlay: overlayView(b, 'divisions'), restock: b.box_restock?.divisions ?? null, prev: await lastBreak(db, 'divisions') },
    entries, draws, weights: ENTRY_WEIGHTS,
  };
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // never let a name run as a spreadsheet formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';

export async function teamsCsv(db: Db, kindIn: BoardKind = 'teams') {
  const kind = kindOf(kindIn);
  const s = await getBoxState(db);
  const rows: { label: string; sale: any }[] = kind === 'teams'
    ? s.teams.map((t) => ({ label: `${t.city} ${t.name}`, sale: t.sale }))
    : s.div.items.map((d) => ({ label: d.name, sale: d.sale }));
  return csv([[kind === 'teams' ? 'Team' : 'Division', 'Owner', 'How', 'Price', 'Credit used', 'Due', 'Won on suppy', 'Hits'],
    ...rows.filter((t) => t.sale).map((t) => [t.label, t.sale!.buyer,
      t.sale!.kind === 'suppy' ? 'Main credit' : t.sale!.kind === 'tiktok' ? 'TikTok' : t.sale!.payment === 'credit' ? 'Credit' : t.sale!.payment === 'offplatform' ? 'Off platform' : 'Manual',
      t.sale!.price, t.sale!.creditUsed || '', t.sale!.due || '', t.sale!.kind === 'suppy' ? 'yes' : '', t.sale!.hits ?? ''])]);
}
export async function entriesCsv(db: Db) {
  const e = await computeEntries(db);
  return csv([['Name', 'Entries', 'L3 spots', 'L2 spots', 'L1 spots', 'Teams', 'Adjustment'], ...e.rows.map((r) => [r.name, r.total, r.l3, r.l2, r.l1, r.teams, r.adjust])]);
}
