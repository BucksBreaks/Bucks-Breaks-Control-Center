import type { Db } from '../db.js';
import { TikTokClient } from './client.js';
import { processOrder } from './ingest.js';

const NUDGE_DELAY_MS = 150;
/** Order Detail retries for an order whose alert came before TikTok shows it as paid. */
const DETAIL_RETRY_MS = [700, 1500, 3000];

/**
 * Order reader: every 1.5 s (and at once when a TikTok webhook arrives) asks TikTok for orders updated since the last check
 * (with 60 s overlap), and applies them idempotently. Failures only affect this loop:
 * the console keeps working, and the next tick retries with backoff.
 */
export class OrderPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = true;
  private nudged = false;
  private nextAt = 0;
  private detailQueue = new Map<string, number>(); // order ID → tries so far
  private detailRunning = false;

  constructor(private db: Db, private clients: { live: TikTokClient | null; rehearsal: TikTokClient }, private intervalMs = 1500) {}

  start() { this.stopped = false; this.schedule(500); }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }

  /**
   * TikTok just told us an order changed (webhook): check now instead of waiting for the next pass.
   * If a pass is already running, one more runs right after it, so a change that lands mid-pass is not missed.
   */
  nudge() {
    if (this.stopped) return;
    if (this.running) { this.nudged = true; return; }
    // A short wait lets a burst of webhooks (one per order) share one check, and never pushes a sooner check back.
    if (this.nextAt - Date.now() > NUDGE_DELAY_MS) this.schedule(NUDGE_DELAY_MS);
  }

  /**
   * TikTok's alert named these orders: read them straight away with Order Detail, which (unlike Order Search)
   * doesn't run seconds behind. Same idempotent placement as the regular pass, so it can never double-place.
   * Any failure just leaves the order to the regular pass.
   */
  fetchOrders(orderIds: string[]) {
    if (this.stopped) return;
    for (const id of orderIds) if (/^\d{1,30}$/.test(id) && !this.detailQueue.has(id)) this.detailQueue.set(id, 0);
    void this.drainDetails();
  }

  private async drainDetails(): Promise<void> {
    if (this.detailRunning) return;
    this.detailRunning = true;
    try {
      while (this.detailQueue.size && !this.stopped) {
        const batch = [...this.detailQueue.entries()].slice(0, 50);
        for (const [id] of batch) this.detailQueue.delete(id);
        const retry = await this.fetchDetail(batch.map(([id]) => id));
        for (const [id, tries] of batch) {
          if (!retry.has(id) || tries >= DETAIL_RETRY_MS.length) continue;
          setTimeout(() => { if (!this.stopped && !this.detailQueue.has(id)) { this.detailQueue.set(id, tries + 1); void this.drainDetails(); } }, DETAIL_RETRY_MS[tries]);
        }
      }
    } finally { this.detailRunning = false; }
  }

  /** Returns the IDs worth another look (not found yet, or not paid yet). */
  private async fetchDetail(ids: string[]): Promise<Set<string>> {
    const retry = new Set(ids);
    try {
      const b = (await this.db.query('select tiktok_mode, watch_since from board where id = 1')).rows[0];
      if (b.tiktok_mode === 'off') return new Set();
      const client = b.tiktok_mode === 'live' ? this.clients.live : this.clients.rehearsal;
      if (!client) return new Set();
      const watchSince = Math.floor(new Date(b.watch_since ?? Date.now()).getTime() / 1000);
      const data = await client.getOrders(ids);
      for (const o of data?.orders ?? []) {
        await processOrder(this.db, o, watchSince);
        if (o.status !== 'UNPAID') retry.delete(String(o.id));
      }
    } catch (e: any) {
      console.error('[order detail]', String(e?.message ?? e));
    }
    return retry;
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.nextAt = Date.now() + ms;
    this.timer = setTimeout(() => this.tick().then((next) => {
      if (this.nudged) { this.nudged = false; next = Math.min(next, NUDGE_DELAY_MS); }
      this.schedule(next);
    }), ms);
  }

  /** One polling pass. Returns the delay before the next pass. Never throws. */
  async tick(): Promise<number> {
    if (this.running) return this.intervalMs;
    this.running = true;
    const lockClient = await this.db.connect().catch(() => null);
    try {
      if (!lockClient) return this.intervalMs * 2;
      const got = (await lockClient.query('select pg_try_advisory_lock(7002) as ok')).rows[0].ok;
      if (!got) return this.intervalMs;
      try {
        const b = (await this.db.query('select tiktok_mode, watch_since, poll_cursor, poll_failures from board where id = 1')).rows[0];
        if (b.tiktok_mode === 'off') return this.intervalMs;
        const client = b.tiktok_mode === 'live' ? this.clients.live : this.clients.rehearsal;
        if (!client) {
          await this.db.query(`update board set poll_last_error = $1, poll_last_error_at = now(), poll_failures = poll_failures + 1 where id = 1`, ['TikTok settings are missing on the server (see setup steps).']);
          return 15000;
        }
        const watchSince = Math.floor(new Date(b.watch_since ?? Date.now()).getTime() / 1000);
        let cursor = Number(b.poll_cursor ?? watchSince - 300);
        try {
          let pageToken: string | undefined;
          let maxUpdate = cursor;
          for (let page = 0; page < 10; page++) {
            const data = await client.searchOrdersUpdatedSince(Math.max(0, cursor - 60), pageToken);
            for (const o of data?.orders ?? []) {
              await processOrder(this.db, o, watchSince);
              maxUpdate = Math.max(maxUpdate, Number(o.update_time ?? 0));
            }
            pageToken = data?.next_page_token || undefined;
            if (!pageToken) break;
          }
          await this.db.query(`update board set poll_cursor = $1, poll_last_ok_at = now(), poll_failures = 0, poll_last_error = null where id = 1`, [maxUpdate]);
          return this.intervalMs;
        } catch (e: any) {
          const failures = Number(b.poll_failures ?? 0) + 1;
          await this.db.query(`update board set poll_last_error = $1, poll_last_error_at = now(), poll_failures = $2 where id = 1`, [String(e?.message ?? e).slice(0, 300), failures]);
          console.error('[poller]', String(e?.message ?? e));
          return Math.min(30000, this.intervalMs * 2 ** Math.min(failures, 3));
        }
      } finally {
        await lockClient.query('select pg_advisory_unlock(7002)').catch(() => {});
      }
    } catch (e: any) {
      console.error('[poller] unexpected', e?.message);
      return this.intervalMs * 2;
    } finally {
      lockClient?.release();
      this.running = false;
    }
  }
}
