import type { Db } from './db.js';
import { TEAMS } from './teams.js';
import { overlayCols, BoardKind, BOARD_KINDS } from './boxbreak.js';

/**
 * Keeps the stream overlays (Firebase, the same data the old controller pages write) in step with the app.
 * - Teams tab -> 32-team board (teamBreakSold): a team with an owner is crossed off.
 * - Divisionals tab -> division board (sold): a division with an owner crosses off its 4 teams.
 * Each only runs while switched on. Writes all 32 team codes at once (PATCH), so repeating it is harmless.
 */
export class OverlaySync {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private running = false;
  private st: Record<BoardKind, { lastPushed: string; lastUrl: string; nextTry: number; failures: number }> = {
    teams: { lastPushed: '', lastUrl: '', nextTry: 0, failures: 0 },
    divisions: { lastPushed: '', lastUrl: '', nextTry: 0, failures: 0 },
  };
  constructor(private db: Db, private intervalMs = 800, private fetchImpl: typeof fetch = fetch) {}

  start() { this.stopped = false; this.loop(); }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }
  private loop() { if (this.stopped) return; this.timer = setTimeout(() => this.tick().finally(() => this.loop()), this.intervalMs); }

  /** Returns true when anything was written. */
  async tick(): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      let wrote = false;
      for (const k of BOARD_KINDS) wrote = (await this.syncOne(k)) || wrote;
      return wrote;
    } catch (e: any) {
      console.error('[overlay]', e?.message);
      return false;
    } finally { this.running = false; }
  }

  private async syncOne(kind: BoardKind): Promise<boolean> {
    const c = overlayCols(kind);
    const st = this.st[kind];
    const b = (await this.db.query(`select ${c.on} as on, ${c.url} as url from board where id = 1`)).rows[0];
    if (!b?.on || !b.url) { st.lastPushed = ''; return false; }
    const taken = new Set((await this.db.query(`select team from team_sales where status = 'active' and board = $1`, [kind])).rows.map((r) => r.team));
    const body: Record<string, true | null> = {};
    for (const t of TEAMS) body[t.abbr] = (kind === 'teams' ? taken.has(t.abbr) : taken.has(t.division)) ? true : null;
    const text = JSON.stringify(body);
    if (text === st.lastPushed && b.url === st.lastUrl) return false;
    if (Date.now() < st.nextTry) return false;
    try {
      const res = await this.fetchImpl(b.url + '.json', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: text, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`overlay answered HTTP ${res.status}`);
      st.lastPushed = text; st.lastUrl = b.url; st.failures = 0; st.nextTry = 0;
      await this.db.query(`update board set ${c.ok} = now(), ${c.err} = null where id = 1`);
      return true;
    } catch (e: any) {
      st.failures++;
      st.nextTry = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(st.failures, 5));
      const msg = e?.name === 'TimeoutError' ? 'overlay did not answer' : String(e?.message ?? e).slice(0, 150);
      await this.db.query(`update board set ${c.err} = $1, version = version + 1 where id = 1`, [msg]);
      await this.db.query(`select pg_notify('board_changed', '1')`);
      return false;
    }
  }
}
