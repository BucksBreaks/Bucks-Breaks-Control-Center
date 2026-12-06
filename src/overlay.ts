import type { Db } from './db.js';
import { TEAMS } from './teams.js';

/**
 * Keeps the 32-team stream overlay (Firebase, same data the old team controller writes) in step with the
 * Teams tab: a team with an owner is crossed off, an open team is not. Only runs while switched on.
 * Writes all 32 teams at once (PATCH), so repeating it is harmless.
 */
export class OverlaySync {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private running = false;
  private lastPushed = '';
  private lastUrl = '';
  private nextTry = 0;
  private failures = 0;
  constructor(private db: Db, private intervalMs = 800, private fetchImpl: typeof fetch = fetch) {}

  start() { this.stopped = false; this.loop(); }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }
  private loop() { if (this.stopped) return; this.timer = setTimeout(() => this.tick().finally(() => this.loop()), this.intervalMs); }

  async tick(): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      const b = (await this.db.query('select overlay_on, overlay_url from board where id = 1')).rows[0];
      if (!b?.overlay_on || !b.overlay_url) { this.lastPushed = ''; return false; }
      const sold = new Set((await this.db.query(`select team from team_sales where status = 'active'`)).rows.map((r) => r.team));
      const body: Record<string, true | null> = {};
      for (const t of TEAMS) body[t.abbr] = sold.has(t.abbr) ? true : null;
      const text = JSON.stringify(body);
      if (text === this.lastPushed && b.overlay_url === this.lastUrl) return false;
      if (Date.now() < this.nextTry) return false;
      try {
        const res = await this.fetchImpl(b.overlay_url + '.json', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: text, signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`overlay answered HTTP ${res.status}`);
        this.lastPushed = text; this.lastUrl = b.overlay_url; this.failures = 0; this.nextTry = 0;
        await this.db.query('update board set overlay_last_ok_at = now(), overlay_error = null where id = 1');
        return true;
      } catch (e: any) {
        this.failures++;
        this.nextTry = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(this.failures, 5));
        const msg = e?.name === 'TimeoutError' ? 'overlay did not answer' : String(e?.message ?? e).slice(0, 150);
        await this.db.query(`update board set overlay_error = $1, version = version + 1 where id = 1`, [msg]);
        await this.db.query(`select pg_notify('board_changed', '1')`);
        return false;
      }
    } catch (e: any) {
      console.error('[overlay]', e?.message);
      return false;
    } finally { this.running = false; }
  }
}
