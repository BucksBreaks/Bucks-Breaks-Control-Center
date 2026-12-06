import type { Db } from '../db.js';
import { boardTx, audit } from '../db.js';
import { SKU_MAP, LISTINGS, DIVISIONS } from '../catalog.js';
import { placeTikTokLine } from '../engine.js';
import { placeTikTokTeamLine, flagCancelledTeam } from '../boxbreak.js';

export const PAID_STATUSES = new Set(['AWAITING_SHIPMENT', 'PARTIALLY_SHIPPING', 'AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED']);
const OUR_PRODUCTS = new Set(LISTINGS.map((l) => l.productId));

export interface ProcessStats { seen: number; placed: number; skipped: number }

/**
 * Applies one TikTok order (as returned by Order Search / Order Detail) to the suppy.
 * Idempotent: the same order can be processed any number of times (duplicates, overlap, retries).
 */
export async function processOrder(db: Db, order: any, watchSinceSec: number, stats: ProcessStats = { seen: 0, placed: 0, skipped: 0 }): Promise<ProcessStats> {
  const orderId = String(order?.id ?? '');
  if (!/^\d{1,30}$/.test(orderId) && !/^[A-Za-z0-9_-]{1,40}$/.test(orderId)) return stats;
  // The box-break team listing picked on the Teams tab (only when it was read in the same mode as now).
  // (and the divisional helmet-break listing picked on the Divisionals tab)
  const b = (await db.query('select team_listing, division_listing, tiktok_mode from board where id = 1')).rows[0];
  const productFor = (l: any) => (l && l.mode === b.tiktok_mode ? String(l.productId) : null);
  const teamProduct = productFor(b?.team_listing);
  const divProduct = productFor(b?.division_listing);
  const boardOf = (li: any): 'teams' | 'divisions' | null =>
    teamProduct !== null && String(li?.product_id) === teamProduct ? 'teams' : divProduct !== null && String(li?.product_id) === divProduct ? 'divisions' : null;
  const isTeamLine = (li: any) => boardOf(li) !== null;
  const lines = (Array.isArray(order.line_items) ? order.line_items : []).filter((li: any) => SKU_MAP.has(String(li?.sku_id)) || OUR_PRODUCTS.has(String(li?.product_id)) || isTeamLine(li));
  if (!lines.length) return stats;
  stats.seen += lines.length;

  // Fast path: nothing changed since we last saw this order → no write, no screen refresh.
  const known = (await db.query('select line_id, order_status, line_status, update_time, result from order_lines where order_id = $1', [orderId])).rows;
  const unchanged = lines.every((li: any) => known.find((k) => k.line_id === String(li.id) && k.order_status === order.status
    && (k.line_status ?? null) === (li.display_status ?? null) && Number(k.update_time) === Number(order.update_time) && k.result !== 'pending'));
  if (unchanged) { stats.skipped += lines.length; return stats; }

  await boardTx(db, async (tx) => {
    for (const li of lines) {
      const lineId = String(li.id ?? '');
      const skuId = String(li.sku_id ?? '');
      const entry = SKU_MAP.get(skuId);
      const buyer = String(order.buyer_nickname ?? '').trim() || 'TikTok buyer';
      const buyerRef = order.user_id ? String(order.user_id) : null;
      const prev = (await tx.query('select result, claim_id from order_lines where order_id = $1 and line_id = $2', [orderId, lineId])).rows[0];
      const cancelled = order.status === 'CANCELLED' || li.display_status === 'CANCELLED';
      const paid = !cancelled && PAID_STATUSES.has(order.status) && Number(order.paid_time) > 0;
      let result = 'pending';
      let detail: string | null = null;
      let claimId: number | null = prev?.claim_id ?? null;

      if (isTeamLine(li)) {
        // Box-break team bought outright on TikTok.
        if (cancelled) {
          result = 'cancelled';
          if (prev?.result !== 'cancelled') await flagCancelledTeam(tx, orderId, lineId, buyer);
        } else if (!paid) {
          result = 'pending'; detail = `waiting for payment (${order.status})`;
        } else if (Number(order.paid_time) < watchSinceSec) {
          result = 'before_start'; detail = 'paid before auto-fill was switched on';
        } else if (prev && ['placed', 'matched_manual', 'duplicate', 'removed', 'conflict', 'unknown_sku'].includes(prev.result)) {
          result = prev.result;
        } else {
          const priceRaw = li.sale_price ?? li.original_price;
          const price = priceRaw !== undefined && priceRaw !== null && priceRaw !== '' && Number.isFinite(Number(priceRaw)) ? Number(priceRaw) : null;
          const r = await placeTikTokTeamLine(tx, { orderId, lineId, skuId, productId: String(li.product_id), buyer, price }, boardOf(li)!);
          result = r.result; detail = r.detail;
          if (r.result !== 'duplicate') { if (r.result === 'placed') stats.placed++; await audit(tx, 'tiktok', 'team_order_line', { orderId, lineId, result: r.result, detail: r.detail }); }
        }
      } else if (!entry) {
        result = 'unknown_sku';
        detail = 'SKU not in the suppy catalog';
        if (!prev) await tx.query(`insert into alerts (kind, message, order_id, line_id) values ('review', $1, $2, $3)`, [`TikTok order from ${buyer} has a suppy product with an unknown SKU (${skuId}). Place it by hand.`, orderId, lineId]);
      } else if (cancelled) {
        result = 'cancelled';
        if (prev?.result !== 'cancelled') {
          const c = (await tx.query(`select * from claims where order_id = $1 and line_id = $2 and status = 'active'`, [orderId, lineId])).rows[0];
          if (c) {
            await tx.query('update claims set flag = $2 where id = $1', [c.id, 'TikTok order cancelled — remove this buyer?']);
            await tx.query(`insert into alerts (kind, message, claim_id, order_id, line_id) values ('cancelled', $1, $2, $3, $4)`, [`TikTok order from ${buyer} (${entry.level} ${DIVISIONS[entry.division]}) was cancelled. Remove them from the board if the spot should reopen.`, c.id, orderId, lineId]);
          }
        }
      } else if (!paid) {
        result = 'pending';
        detail = `waiting for payment (${order.status})`;
      } else if (Number(order.paid_time) < watchSinceSec) {
        result = 'before_start';
        detail = 'paid before auto-fill was switched on';
      } else if (li.is_gift === true) {
        result = 'review';
        if (prev?.result !== 'review') await tx.query(`insert into alerts (kind, message, order_id, line_id) values ('review', $1, $2, $3)`, [`TikTok gift line from ${buyer} for ${entry.level} ${DIVISIONS[entry.division]}. Check it and place by hand.`, orderId, lineId]);
      } else if (prev && ['placed', 'placed_displaced', 'matched_manual', 'duplicate', 'placed_by_operator', 'removed', 'conflict', 'no_round'].includes(prev.result)) {
        result = prev.result; // already handled; never re-place
      } else {
        const r = await placeTikTokLine(tx, { orderId, lineId, skuId, productId: entry.productId, level: entry.level, division: entry.division, buyer, buyerRef });
        result = r.result; detail = r.detail; claimId = r.claimId;
        if (r.result !== 'duplicate') { stats.placed += r.claimId ? 1 : 0; await audit(tx, 'tiktok', 'order_line', { orderId, lineId, result: r.result, detail: r.detail }); }
      }

      await tx.query(
        `insert into order_lines (order_id, line_id, sku_id, product_id, buyer, buyer_ref, order_status, line_status, paid_time, create_time, update_time, result, detail, claim_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         on conflict (order_id, line_id) do update set order_status = excluded.order_status, line_status = excluded.line_status, paid_time = excluded.paid_time,
           update_time = excluded.update_time, result = excluded.result, detail = coalesce(excluded.detail, order_lines.detail), claim_id = coalesce(excluded.claim_id, order_lines.claim_id),
           buyer = excluded.buyer, last_seen = now()`,
        [orderId, lineId, skuId, String(li.product_id ?? ''), buyer, buyerRef, order.status ?? null, li.display_status ?? null,
         order.paid_time ?? null, order.create_time ?? null, order.update_time ?? null, result, detail, claimId],
      );
    }
  });
  return stats;
}
