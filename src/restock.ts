import type { Db } from './db.js';
import { boardTx, audit, takeLease, releaseLease } from './db.js';
import { randomBytes } from 'node:crypto';
import { UserError } from './format.js';
import { LISTINGS, DIVISIONS, WAREHOUSE_ID, skusFor, defaultListingFormat } from './catalog.js';
import { listingOf, type BoardKind } from './boxbreak.js';
import type { TikTokClient } from './tiktok/client.js';

/**
 * Restock in TikTok (Bailey, 10 Dec 2026). One operator tap puts 1 in stock for every OPEN spot
 * and 0 for every taken spot. Only ever 0 or 1, never more, so a spot can never be sold twice:
 * - Suppy: the level's selling round (next if open, otherwise current), on the listing the
 *   operator picks; the level's other listing is set to 0 so only one listing sells.
 * - Divisional break: the saved divisional listing, against the divisional board.
 * Buyers are never changed. Afterwards, anyone added while the write was in flight is set
 * back to 0, and the stock is read back from TikTok to check it.
 */

export type StockLine = { skuId: string; quantity: 0 | 1 };
export interface RestockResult { message: string; stocked: string[]; zeroed: string[]; listingActive: boolean | null }

// One restock at a time. A lease (not a session lock) so a dropped connection can't block restocks:
// each restock has its own owner id, and the lease runs out after 2 minutes whatever happens.
async function withRestockLock<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  const owner = 'restock-' + randomBytes(6).toString('hex');
  if (!(await takeLease(db, 'restock', 120, owner))) throw new UserError('A restock is already running. Wait a moment and look at the board.');
  try { return await fn(); } finally { await releaseLease(db, 'restock', owner).catch(() => {}); }
}

const qty = (p: any, skuId: string, warehouseId: string): number | null => {
  const s = (p?.skus ?? []).find((x: any) => String(x.id) === skuId);
  const inv = (s?.inventory ?? []).find((i: any) => String(i.warehouse_id) === warehouseId) ?? (s?.inventory ?? [])[0];
  return inv ? Number(inv.quantity) : null;
};
const isActive = (p: any): boolean | null => (p?.status ? String(p.status) === 'ACTIVATE' : null);
const notActiveNote = (title: string) => ` Heads up: "${title}" is not active in TikTok, so nobody can buy it until you activate it in Seller Center.`;

async function sellingRound(db: Db, roundId: number) {
  const r = (await db.query('select id, level, seq, status, format from rounds where id = $1', [roundId])).rows[0];
  if (!r || r.status === 'done') throw new UserError('That round is finished. Refresh the page.');
  const others = (await db.query(`select id, seq, status from rounds where level = $1 and status in ('current','next')`, [r.level])).rows;
  const next = others.find((x) => x.status === 'next');
  if (r.status === 'current' && next) throw new UserError(`${r.level} already has a NEXT round, and new TikTok orders go there. Restock the NEXT round instead.`);
  if (r.status === 'next') {
    const cur = others.find((x) => x.status === 'current');
    if (cur) {
      const open = 8 - Number((await db.query(`select count(*)::int n from claims where round_id = $1 and status = 'active'`, [cur.id])).rows[0].n);
      if (open > 0) throw new UserError(`${r.level} round ${cur.seq} still has ${open} open spot${open === 1 ? '' : 's'}. Fill it before restocking the next round, or new orders would land in the wrong round.`);
    }
  }
  return r as { id: number; level: string; seq: number; status: string; format: string };
}
const takenIn = async (db: Db, roundId: number) =>
  new Set<number>((await db.query(`select division from claims where round_id = $1 and status = 'active'`, [roundId])).rows.map((x) => Number(x.division)));

/** What the button will do, without touching TikTok. */
export async function previewSuppyRestock(db: Db, roundId: number, listingFormat?: string) {
  const r = await sellingRound(db, roundId);
  const fmt = listingFormat || defaultListingFormat(r.level, r.format);
  const listing = LISTINGS.find((l) => l.level === r.level && l.format === fmt);
  if (!listing) throw new UserError(`There is no ${r.level} ${fmt} listing.`);
  const taken = await takenIn(db, r.id);
  return {
    round: r, listing,
    others: LISTINGS.filter((l) => l.level === r.level && l.productId !== listing.productId),
    open: DIVISIONS.map((_, d) => d).filter((d) => !taken.has(d)),
    taken: [...taken].sort(),
  };
}

export async function restockSuppy(db: Db, client: TikTokClient, mode: string, actor: string, p: { roundId: number; listing?: string }): Promise<RestockResult> {
  return withRestockLock(db, async () => {
    const plan = await previewSuppyRestock(db, Number(p.roundId), p.listing ? String(p.listing) : undefined);
    const { round, listing, others } = plan;
    if (!plan.open.length) throw new UserError(`Every ${round.level} spot in round ${round.seq} is taken. Nothing to restock.`);
    const skuOf = (d: number) => skusFor(round.level, d).find((s) => s.productId === listing.productId)!.skuId;

    // 1. Read first: every SKU must be in TikTok before anything is written.
    const before = await client.getProduct(listing.productId);
    const missing = DIVISIONS.filter((_, d) => qty(before, skuOf(d), WAREHOUSE_ID) === null);
    if (missing.length) throw new UserError(`TikTok's ${round.level} ${listing.format} listing is missing ${missing.join(', ')}. Nothing was changed.`);

    // 2. Write: chosen listing 1/0, the level's other listing all 0.
    const open = new Set(plan.open);
    const lines: StockLine[] = DIVISIONS.map((_, d) => ({ skuId: skuOf(d), quantity: open.has(d) ? 1 : 0 }));
    await client.setStock(listing.productId, lines, WAREHOUSE_ID);
    for (const o of others) await client.setStock(o.productId, o.skus.map((skuId) => ({ skuId, quantity: 0 as const })), WAREHOUSE_ID);

    // 3. Anyone added by hand while we were writing: back to 0 straight away (TikTok buyers already took their unit).
    const late = (await db.query(`select id, division from claims where round_id = $1 and status = 'active' and kind in ('manual','reserved')`, [round.id])).rows
      .filter((c) => open.has(Number(c.division)));
    if (late.length) {
      await client.setStock(listing.productId, late.map((c) => ({ skuId: skuOf(Number(c.division)), quantity: 0 as const })), WAREHOUSE_ID);
      await db.query(`update claims set stock_done = true, stock_error = null where id = any($1)`, [late.map((c) => c.id)]);
      for (const c of late) open.delete(Number(c.division));
    }

    // 4. Read back and check.
    const after = await client.getProduct(listing.productId);
    const wrong = DIVISIONS.filter((_, d) => { const q = qty(after, skuOf(d), WAREHOUSE_ID); return open.has(d) ? q === null || q > 1 : q !== 0; });
    const active = isActive(after);
    const stocked = DIVISIONS.filter((_, d) => open.has(d));
    const zeroed = DIVISIONS.filter((_, d) => !open.has(d));
    await boardTx(db, async (tx) => {
      await tx.query('update rounds set restock = $2 where id = $1', [round.id, JSON.stringify({ at: new Date().toISOString(), listing: listing.format, stocked: stocked.length, mode, ok: !wrong.length })]);
      await audit(tx, actor, 'restock_suppy', { roundId: round.id, level: round.level, seq: round.seq, productId: listing.productId, listing: listing.format, mode, stocked, zeroed, othersZeroed: others.map((o) => o.productId), wrong, active });
    });
    if (wrong.length) throw new UserError(`Restock sent, but TikTok shows the wrong stock for ${wrong.join(', ')}. Check the ${round.level} ${listing.format} listing in Seller Center.`);
    const where = mode === 'rehearsal' ? ' (practice shop)' : '';
    return {
      stocked, zeroed, listingActive: active,
      message: `${round.level} restocked${where}: ${stocked.length} open spot${stocked.length === 1 ? '' : 's'} on the ${listing.format === 'MAIN' ? 'Main' : listing.format} listing${others.length ? `, ${others.map((o) => o.format).join('/')} listing set to 0` : ''}.` + (active === false ? notActiveNote(String(after?.title ?? listing.format)) : ''),
    };
  });
}

// ---------------------------------------------------------------- divisional (and team) break boards
export async function previewBoardRestock(db: Db, kind: BoardKind) {
  const listing = await listingOf(db, kind);
  if (!listing) throw new UserError(`Pick the ${kind === 'divisions' ? 'divisional' : 'team'} listing first.`);
  const owned = new Set<string>((await db.query(`select team from team_sales where status = 'active' and board = $1`, [kind])).rows.map((x) => x.team));
  return { listing, open: listing.teams.filter((t) => !owned.has(t.abbr)), taken: listing.teams.filter((t) => owned.has(t.abbr)) };
}

export async function restockBoard(db: Db, client: TikTokClient, mode: string, actor: string, kind: BoardKind): Promise<RestockResult> {
  return withRestockLock(db, async () => {
    const plan = await previewBoardRestock(db, kind);
    const { listing } = plan;
    const word = kind === 'divisions' ? 'division' : 'team';
    if (listing.mode !== mode) throw new UserError(`The ${word} listing was read in ${listing.mode === 'live' ? 'Live' : 'Rehearsal'} mode, but TikTok is set to ${mode === 'live' ? 'Live' : 'Rehearsal'}. Pick the listing again in this mode first.`);
    if (!plan.open.length) throw new UserError(`Every ${word} is taken. Start the next break to empty the board, then restock.`);
    const wh = String(listing.warehouseId || WAREHOUSE_ID);

    const before = await client.getProduct(listing.productId);
    const missing = listing.teams.filter((t) => qty(before, t.skuId, wh) === null);
    if (missing.length) throw new UserError(`TikTok's listing no longer has ${missing.map((t) => t.abbr).join(', ')}. Re-read the listing, then try again. Nothing was changed.`);

    const open = new Set(plan.open.map((t) => t.abbr));
    await client.setStock(listing.productId, listing.teams.map((t) => ({ skuId: t.skuId, quantity: open.has(t.abbr) ? 1 : 0 })), wh);

    const late = (await db.query(`select id, team from team_sales where status = 'active' and board = $1 and kind in ('manual','suppy')`, [kind])).rows.filter((x) => open.has(x.team));
    if (late.length) {
      await client.setStock(listing.productId, late.map((x) => ({ skuId: listing.teams.find((t) => t.abbr === x.team)!.skuId, quantity: 0 as const })), wh);
      await db.query(`update team_sales set stock_done = true, stock_error = null where id = any($1)`, [late.map((x) => x.id)]);
      for (const x of late) open.delete(x.team);
    }

    const after = await client.getProduct(listing.productId);
    const wrong = listing.teams.filter((t) => { const q = qty(after, t.skuId, wh); return open.has(t.abbr) ? q === null || q > 1 : q !== 0; }).map((t) => t.abbr);
    const active = isActive(after);
    const stocked = listing.teams.filter((t) => open.has(t.abbr)).map((t) => t.abbr);
    const zeroed = listing.teams.filter((t) => !open.has(t.abbr)).map((t) => t.abbr);
    await boardTx(db, async (tx) => {
      await tx.query(`update board set box_restock = coalesce(box_restock, '{}'::jsonb) || jsonb_build_object($1::text, $2::jsonb) where id = 1`,
        [kind, JSON.stringify({ at: new Date().toISOString(), stocked: stocked.length, mode, ok: !wrong.length })]);
      await audit(tx, actor, 'restock_board', { kind, productId: listing.productId, title: listing.title, mode, stocked, zeroed, wrong, active });
    });
    if (wrong.length) throw new UserError(`Restock sent, but TikTok shows the wrong stock for ${wrong.join(', ')}. Check "${listing.title}" in Seller Center.`);
    const where = mode === 'rehearsal' ? ' (practice shop)' : '';
    return {
      stocked, zeroed, listingActive: active,
      message: `Restocked${where}: ${stocked.length} open ${word}${stocked.length === 1 ? '' : 's'} on "${listing.title}"${zeroed.length ? `; ${zeroed.length} taken kept at 0` : ''}.` + (active === false ? notActiveNote(listing.title) : ''),
    };
  });
}
