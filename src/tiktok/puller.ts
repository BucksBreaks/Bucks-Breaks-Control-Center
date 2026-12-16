import type { Db } from '../db.js';
import { takeLease, releaseLease } from '../db.js';
import { TikTokClient } from './client.js';
import { skusFor, WAREHOUSE_ID } from '../catalog.js';

/**
 * Automatic stock pull. For every manual buyer or pluck in a level's SELLING round
 * (next round if open, otherwise current), set that division's SKUs to 0 in TikTok.
 * It only ever writes 0: repeating it is harmless and it can never cause an oversell.
 * Failures retry with backoff and show on the spot; nothing else is blocked.
 */
export class StockPuller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = true;
  constructor(private db: Db, private clients: { live: TikTokClient | null; rehearsal: TikTokClient }, private intervalMs = 700) {}

  start() { this.stopped = false; this.loop(); }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }
  private gen = 0;
  /** A pass that hasn't finished in 2 minutes is abandoned so the loop keeps going (16 Dec 2026). */
  private loop() {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      let t: NodeJS.Timeout | undefined;
      const stalled = new Promise<void>((r) => { t = setTimeout(() => { this.running = false; this.gen++; console.error('[puller] a pass took too long; starting a new one'); r(); }, 120000); });
      Promise.race([this.tick(), stalled]).finally(() => { clearTimeout(t); this.loop(); });
    }, this.intervalMs);
  }

  /** Box-break teams given out by hand (outright or with Main credit): set that team's SKU to 0. */
  private async pullTeams(client: TikTokClient, mode: string): Promise<number> {
    const b = (await this.db.query('select team_listing, division_listing from board where id = 1')).rows[0];
    let n = 0;
    for (const [board, listing] of [['teams', b?.team_listing], ['divisions', b?.division_listing]] as const) n += await this.pullBoard(client, mode, board, listing);
    return n;
  }

  private async pullBoard(client: TikTokClient, mode: string, board: string, listing: any): Promise<number> {
    if (!listing || listing.mode !== mode) return 0;
    const todo = (await this.db.query(
      `select id, sku_id from team_sales where status = 'active' and stock_done = false and kind in ('manual','suppy') and board = $2
         and product_id = $1 and sku_id is not null and (stock_next_try is null or stock_next_try <= now()) order by id limit 32`, [String(listing.productId), board])).rows;
    if (!todo.length) return 0;
    let err: string | null = null;
    try { await client.zeroStock(String(listing.productId), [...new Set(todo.map((t) => String(t.sku_id)))], String(listing.warehouseId || WAREHOUSE_ID)); }
    catch (e: any) { err = String(e?.message ?? e).slice(0, 200); }
    for (const t of todo) {
      if (!err) await this.db.query(`update team_sales set stock_done = true, stock_error = null, stock_next_try = null where id = $1 and stock_done = false`, [t.id]);
      else await this.db.query(`update team_sales set stock_error = $2, stock_attempts = stock_attempts + 1,
             stock_next_try = now() + make_interval(secs => least(30, power(2, least(stock_attempts, 5)))) where id = $1`, [t.id, err]);
    }
    if (err) await this.db.query(`update board set version = version + 1 where id = 1; select pg_notify('board_changed', '1')`);
    return err ? 0 : todo.length;
  }

  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    const gen = ++this.gen;
    let done = 0;
    try {
      // Short lease instead of a session lock: it runs out by itself if this process or its connection dies.
      if (!(await takeLease(this.db, 'stock_puller', 150))) return 0;
      try {
        const b = (await this.db.query('select tiktok_mode, auto_pull from board where id = 1')).rows[0];
        if (!b.auto_pull || b.tiktok_mode === 'off') return 0;
        const client = b.tiktok_mode === 'live' ? this.clients.live : this.clients.rehearsal;
        if (!client) return 0;
        const todo = (await this.db.query(
          `select c.id, c.division, r.level from claims c join rounds r on r.id = c.round_id
           where c.status = 'active' and c.stock_done = false and c.kind in ('manual','reserved')
             and r.status in ('current','next')
             and r.id = (select r2.id from rounds r2 where r2.level = r.level and r2.status in ('current','next') order by (r2.status = 'next') desc limit 1)
             and (c.stock_next_try is null or c.stock_next_try <= now())
           order by c.id limit 16`)).rows;
        done += await this.pullTeams(client, b.tiktok_mode);
        if (!todo.length) { if (done) await this.db.query(`update board set version = version + 1 where id = 1; select pg_notify('board_changed', '1')`); return done; }
        // Group SKUs by product: one API call per product, however many divisions.
        const byProduct = new Map<string, { skus: Set<string>; claims: Set<number> }>();
        for (const t of todo) for (const s of skusFor(t.level, t.division)) {
          const g = byProduct.get(s.productId) ?? { skus: new Set(), claims: new Set() };
          g.skus.add(s.skuId); g.claims.add(t.id); byProduct.set(s.productId, g);
        }
        const failed = new Map<number, string>();
        await Promise.all([...byProduct.entries()].map(async ([productId, g]) => {
          try { await client.zeroStock(productId, [...g.skus], WAREHOUSE_ID); }
          catch (e: any) { for (const id of g.claims) failed.set(id, String(e?.message ?? e).slice(0, 200)); }
        }));
        for (const t of todo) {
          const err = failed.get(t.id);
          if (!err) {
            await this.db.query(`update claims set stock_done = true, stock_error = null, stock_next_try = null where id = $1 and stock_done = false`, [t.id]);
            done++;
          } else {
            await this.db.query(
              `update claims set stock_error = $2, stock_attempts = stock_attempts + 1,
                 stock_next_try = now() + make_interval(secs => least(30, power(2, least(stock_attempts, 5)))) where id = $1`, [t.id, err]);
          }
        }
        await this.db.query(`update board set version = version + 1 where id = 1; select pg_notify('board_changed', '1')`);
        return done;
      } finally { if (gen === this.gen) await releaseLease(this.db, 'stock_puller').catch(() => {}); }
    } catch (e: any) {
      console.error('[puller]', e?.message);
      return done;
    } finally { if (gen === this.gen) this.running = false; }
  }
}
