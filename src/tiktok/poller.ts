import type { Db } from '../db.js';
import { takeLease, releaseLease } from '../db.js';
import { TikTokClient } from './client.js';
import { processOrder } from './ingest.js';

const LEASE_SECONDS = 150;

/**
 * Catch-up reader: every few seconds asks TikTok for orders updated since the last check
 * (with 60 s overlap), and applies them idempotently. Failures only affect this loop:
 * the console keeps working, and the next tick retries with backoff.
 */
export class OrderPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = true;
  private gen = 0;

  constructor(private db: Db, private clients: { live: TikTokClient | null; rehearsal: TikTokClient }, private intervalMs = 4000, private stallMs = 120000) {}

  start() { this.stopped = false; this.schedule(500); }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }

  private schedule(ms: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.guardedTick().then((next) => this.schedule(next)), ms);
  }

  /**
   * Watchdog (16 Dec 2026): a pass that hasn't finished in stallMs is abandoned and the loop goes on,
   * so one stuck call can never stop the reader for good. The stall is shown as the last problem.
   */
  async guardedTick(): Promise<number> {
    let timer: NodeJS.Timeout | undefined;
    const stalled = new Promise<'stalled'>((r) => { timer = setTimeout(() => r('stalled'), this.stallMs); });
    const res = await Promise.race([this.tick(), stalled]);
    clearTimeout(timer);
    if (res !== 'stalled') return res;
    this.running = false; // let the next pass start; the stuck one is left to time out on its own
    this.gen++;
    console.error('[poller] a pass took too long; starting a new one');
    await this.db.query(`update board set poll_last_error = $1, poll_last_error_at = now(), poll_failures = poll_failures + 1 where id = 1`,
      ['The order reader got stuck and restarted itself.']).catch(() => {});
    return this.intervalMs;
  }

  /** One polling pass. Returns the delay before the next pass. Never throws. */
  async tick(): Promise<number> {
    if (this.running) return this.intervalMs;
    this.running = true;
    const gen = ++this.gen;
    try {
      // A short lease, not a session lock: if the process or its connection dies, it runs out
      // in LEASE_SECONDS and the reader carries on (16 Dec 2026: a held lock silently stopped it).
      const leased = await takeLease(this.db, 'order_poller', LEASE_SECONDS);
      if (!leased) return this.intervalMs;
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
        if (gen === this.gen) await releaseLease(this.db, 'order_poller').catch(() => {});
      }
    } catch (e: any) {
      console.error('[poller] unexpected', e?.message);
      return this.intervalMs * 2;
    } finally {
      if (gen === this.gen) this.running = false; // a pass abandoned by the watchdog leaves the flag alone
    }
  }
}
