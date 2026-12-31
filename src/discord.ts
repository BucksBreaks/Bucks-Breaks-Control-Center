// Run log in Discord (Bailey, 17 Dec 2026): one message per run per night, posted through a Discord webhook
// and edited in place while the stream runs, so the channel always shows the run as it stands.
// A new night (6 AM to 6 AM Central) starts a new message on the first change of that night, so the channel
// keeps one post per stream night; last night's post stays as it ended. Never pings anyone.
import { createHash } from 'node:crypto';
import type { Db } from './db.js';
import { boardTx, audit } from './db.js';
import { UserError } from './format.js';
import { isBlackBag, isSpeedflex, parseHits } from './hits.js';
import { boxesOpened, runHits } from './runlog.js';
import { nightOf } from './sales.js';
import { TEAM_BY_ABBR } from './teams.js';

export const ENV_WEBHOOK = 'DISCORD_RUNLOG_WEBHOOK_URL';

export function checkWebhookUrl(url: unknown, allowLocal = false): string {
  const u = String(url ?? '').trim().replace(/\?.*$/, '').replace(/\/+$/, '');
  if (/^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(u)) return u;
  if (allowLocal && /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_\-/]+$/.test(u)) return u;
  throw new UserError('That isn\'t a Discord webhook link. In Discord: channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.');
}

/** Only the start of the webhook, so the secret part never goes back to a browser. */
const maskUrl = (u: string) => u.replace(/(\/webhooks\/\d+\/).+$/, '$1••••••');

export async function discordStatus(db: Db) {
  const b = (await db.query('select discord_on, discord_url, discord_error, discord_last_ok_at from board where id = 1')).rows[0];
  const fromEnv = !b.discord_url && !!process.env[ENV_WEBHOOK];
  const url = b.discord_url ?? process.env[ENV_WEBHOOK] ?? null;
  const endedPosts = (await db.query('select count(*)::int n from discord_posts p join runs r on r.id = p.run_id where r.ended_at is not null')).rows[0].n;
  return { on: !!b.discord_on, hasUrl: !!url, url: url ? maskUrl(url) : null, fromEnv, error: b.discord_error, lastOkAt: b.discord_last_ok_at, endedPosts };
}

export async function setDiscord(db: Db, actor: string, p: { on?: unknown; url?: unknown }, allowLocal = false) {
  return boardTx(db, async (tx) => {
    const cur = (await tx.query('select discord_url from board where id = 1')).rows[0].discord_url;
    const url = p.url !== undefined && p.url !== null && p.url !== '' ? checkWebhookUrl(p.url, allowLocal) : cur;
    const on = !!p.on;
    if (on && !url && !process.env[ENV_WEBHOOK]) throw new UserError('Paste the Discord webhook link first.');
    await tx.query('update board set discord_on = $1, discord_url = $2, discord_error = null where id = 1', [on, url]);
    await audit(tx, actor, 'discord', { on, urlChanged: url !== cur });
  });
}

/** "Post a fresh message now": the next sync posts a new message for tonight instead of editing the last one. */
export async function forceDiscordPost(db: Db, actor: string) {
  return boardTx(db, async (tx) => {
    const r = (await tx.query('select id from runs where ended_at is null')).rows[0];
    if (!r) throw new UserError('Start a run first.');
    await tx.query('update board set discord_force = true where id = 1');
    await audit(tx, actor, 'discord_post_now', { runId: r.id });
  });
}

/**
 * "Clear ended runs" (Bailey, 30 Dec): runs on its own once a run ends, and from the button as a backup. Deletes the Discord messages this app posted for runs that have ended.
 * The runs, their hits and the history in the app are not touched. A message already deleted in Discord counts as cleared.
 * Only messages posted through the current webhook can be deleted (Discord rule).
 */
export async function clearEndedPosts(db: Db, actor: string, fetchImpl: typeof fetch = fetch, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  const b = (await db.query('select discord_url from board where id = 1')).rows[0];
  const url = b.discord_url ?? process.env[ENV_WEBHOOK];
  if (!url) throw new UserError('Paste the Discord webhook link first.');
  const rows = (await db.query(
    `select p.run_id, p.night, p.message_id from discord_posts p join runs r on r.id = p.run_id
      where r.ended_at is not null order by p.posted_at`)).rows;
  let cleared = 0, failed = 0;
  const started = Date.now();
  for (const row of rows) {
    if (Date.now() - started > 25000) { failed += rows.length - cleared - failed; break; } // tap again for the rest
    let res: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetchImpl(`${url}/messages/${row.message_id}`, { method: 'DELETE', signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (res?.status !== 429) break;
      const j: any = await res.json().catch(() => ({}));
      await sleep(Math.min(5000, Math.ceil(Number(j.retry_after ?? 1) * 1000) + 100));
    }
    if (res && (res.ok || res.status === 404)) {
      await db.query('delete from discord_posts where run_id = $1 and night = $2 and message_id = $3', [row.run_id, row.night, row.message_id]);
      cleared++;
    } else {
      failed++;
      if (res && (res.status === 401 || res.status === 403)) { failed += rows.length - cleared - failed; break; }
    }
  }
  await audit(db, actor, 'discord_clear_ended', { cleared, failed });
  return { cleared, failed };
}

// ---------------------------------------------------------------- the message
const esc = (s: string) => s.replace(/([\\*_~`|>])/g, '\\$1').replace(/@/g, '@\u200b');
// No square for black: the hit already says BLK. Every hit that isn't black, purple, red or blue gets a gold square (Bailey, 17 Dec).
const isGold = (h: ReturnType<typeof parseHits>[number]) => !isBlackBag(h) && !h.paint && !h.multi && !h.chaser;
// Purple and SF only (Splash, Bailey 19 Dec): purple hits get the purple square, every other hit a white one; SF still gets ⚡.
const marks = (h: ReturnType<typeof parseHits>[number], style: DiscordStyle = 'full') => {
  if (style === 'purple_sf') return [h.paint ? '🟪' : '⬜', isSpeedflex(h) && '⚡'].filter(Boolean).join('');
  const gold = isGold(h);
  return [gold && '🟨', h.paint && '🟪', h.multi && '🟥', h.chaser && '🟦', isSpeedflex(h) && '⚡'].filter(Boolean).join('');
};
const bar = (opened: number, boxes: number) => {
  const n = 20, f = Math.max(0, Math.min(n, Math.round((opened / Math.max(1, boxes)) * n)));
  return '█'.repeat(f) + '░'.repeat(n - f);
};
const nightLabel = (night: string) =>
  new Date(night + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const HITS_BUDGET = 3800; // Discord: 4096 per embed description, 6000 per message

export type DiscordStyle = 'full' | 'purple_sf';
export interface RunView { style?: DiscordStyle; name: string; boxes: number; opened: number; ended: boolean; counts: any; teamCounts: { abbr: string; name: string; count: number }[]; hitList: { team: string | null; raw: string; text: string; index: number }[] }

/** The Discord message for a run. Pure: same run, same message (the time is in `timestamp`, kept out of the change check). */
export function renderRunLog(r: RunView, night: string, now: Date) {
  const c = r.counts;
  const gold = r.hitList.filter((u) => { const h = parseHits(u.raw)[u.index]; return !!h && isGold(h); }).length;
  const pct = Math.round((r.opened / Math.max(1, r.boxes)) * 100);
  // All 32 teams, fewest helmets first (Bailey, 17 Dec), so the teams still waiting on a hit lead the list.
  const anyHelmets = r.teamCounts.some((t) => t.count > 0);
  const teams = anyHelmets ? [...r.teamCounts].sort((a, b) => a.count - b.count || a.abbr.localeCompare(b.abbr)) : [];

  // Hits by team, teams with the most first; hits without a team at the end.
  const byTeam = new Map<string, string[]>();
  for (const u of r.hitList) {
    const h = parseHits(u.raw)[u.index];
    if (!h) continue;
    const k = u.team ?? '';
    const m = marks(h, r.style);
    byTeam.set(k, [...(byTeam.get(k) ?? []), esc(h.text) + (m ? ' ' + m : '')]);
  }
  const order = [...byTeam.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : byTeam.get(b)!.length - byTeam.get(a)!.length || a.localeCompare(b)));
  const lines: string[] = [];
  let used = 0, shown = 0;
  for (const k of order) {
    const hs = byTeam.get(k)!;
    const label = k ? `${TEAM_BY_ABBR.get(k)?.name ?? k}` : 'No team yet';
    const line = `**${esc(label)}** (${hs.length}): ${hs.join(', ')}`;
    if (used + line.length + 1 > HITS_BUDGET) break;
    lines.push(line); used += line.length + 1; shown += hs.length;
  }
  if (shown < r.hitList.length) lines.push(`…and ${r.hitList.length - shown} more hits.`);

  const embeds: any[] = [{
    title: `📦 ${r.name}`.slice(0, 250),
    color: r.ended ? 0x6b7280 : 0x1d4ed8,
    description: `**Boxes opened: ${r.opened} of ${r.boxes}** (${pct}%)\n\`${bar(r.opened, r.boxes)}\`${r.ended ? '\n**Run complete.**' : ''}`,
    fields: (r.style === 'purple_sf'
      ? [['🟪 Purple', c.purple], ['⚡ SF', c.sf], ['All hits', c.hits]]
      // The full key counts gold bags, not black ones (Bailey, 17 Dec).
      : [['🟨 Gold', gold], ['🟪 Purple', c.purple], ['🟥 Multi', c.multi], ['⚡ SF', c.sf], ['🟦 Blue', c.blue], ['All hits', c.hits]]).map(([name, value]) => ({ name, value: String(value), inline: true })).concat(teams.length
      ? [{ name: 'Helmets by team', value: teams.map((t) => `${t.abbr} ${t.count}`).join(' · ').slice(0, 1024), inline: false }] : []),
  }];
  if (lines.length) embeds.push({ title: 'Hits this run', color: 0x1d4ed8, description: lines.join('\n') });
  // The night and time are left out of the change check, so a new night with nothing new posts nothing.
  const hash = createHash('sha256').update(JSON.stringify(embeds)).digest('hex');
  embeds[embeds.length - 1].footer = { text: `Run log · night of ${nightLabel(night)} · ${r.ended ? 'final' : 'updates live during the stream'}` };
  embeds[embeds.length - 1].timestamp = now.toISOString();
  return { payload: { content: '', embeds, allowed_mentions: { parse: [] } }, hash };
}

// ---------------------------------------------------------------- the sync loop
export class DiscordSync {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private running = false;
  private nextTry = 0;
  private failures = 0;
  constructor(private db: Db, private intervalMs = 15000, private fetchImpl: typeof fetch = fetch, private now: () => Date = () => new Date()) {}

  start() { this.stopped = false; this.loop(); }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }
  private loop() { if (this.stopped) return; this.timer = setTimeout(() => this.tick().finally(() => this.loop()), this.intervalMs); }

  /** Returns the number of messages posted, edited or cleared. */
  async tick(): Promise<number> {
    if (this.running || Date.now() < this.nextTry) return 0;
    this.running = true;
    try {
      const b = (await this.db.query('select discord_on, discord_url, discord_force from board where id = 1')).rows[0];
      const url = b.discord_url ?? process.env[ENV_WEBHOOK];
      if (!b.discord_on || !url) return 0;
      const now = this.now();
      const night = nightOf(now);
      // Ending a run clears its posts from Discord (Bailey, 30 Dec). The run stays in the app.
      let sent = 0;
      const ended = (await this.db.query('select count(*)::int n from discord_posts p join runs r on r.id = p.run_id where r.ended_at is not null')).rows[0].n;
      if (ended) {
        const r = await clearEndedPosts(this.db, 'auto', this.fetchImpl);
        sent += r.cleared;
        if (r.failed) throw new Error(`Could not clear ${r.failed} Discord message${r.failed === 1 ? '' : 's'} for ended runs; trying again shortly`);
      }
      const runs = (await this.db.query('select * from runs where ended_at is null order by id')).rows;
      for (const run of runs) sent += await this.syncRun(url, run, night, now, b.discord_force && !run.ended_at);
      if (b.discord_force) await this.db.query('update board set discord_force = false where id = 1');
      if (sent) {
        this.failures = 0;
        await this.db.query('update board set discord_last_ok_at = now(), discord_error = null, version = version + 1 where id = 1');
        await this.db.query(`select pg_notify('board_changed', '1')`);
      }
      return sent;
    } catch (e: any) {
      this.failures++;
      const wait = e?.retryAfterMs ?? Math.min(300000, 5000 * 2 ** Math.min(this.failures, 6));
      this.nextTry = Date.now() + wait;
      const msg = e?.name === 'TimeoutError' ? 'Discord did not answer' : String(e?.message ?? e).slice(0, 200);
      console.error('[discord]', msg);
      await this.db.query('update board set discord_error = $1, version = version + 1 where id = 1', [msg]).catch(() => {});
      await this.db.query(`select pg_notify('board_changed', '1')`).catch(() => {});
      return 0;
    } finally { this.running = false; }
  }

  private async syncRun(url: string, run: any, night: string, now: Date, force: boolean): Promise<number> {
    const v = await runHits(this.db, run);
    const { payload, hash } = renderRunLog({ style: run.discord_style === 'purple_sf' ? 'purple_sf' : 'full', name: run.name, boxes: run.boxes, opened: boxesOpened(run, v.counts.hits), ended: !!run.ended_at, counts: v.counts, teamCounts: v.teamCounts, hitList: v.hitList }, night, now);
    const row = (await this.db.query('select * from discord_posts where run_id = $1 and night = $2', [run.id, night])).rows[0];
    if (run.ended_at) {
      // Not reached (ended runs are cleared in tick), kept as a guard: an ended run is never posted again.
      if (!row || row.content_hash === hash) return 0;
      const ok = await this.send(`${url}/messages/${row.message_id}`, 'PATCH', payload);
      if (ok) await this.db.query('update discord_posts set content_hash = $3, updated_at = now() where run_id = $1 and night = $2', [run.id, night, hash]);
      else await this.db.query('delete from discord_posts where run_id = $1 and night = $2', [run.id, night]);
      return ok ? 1 : 0;
    }
    if (row && !force) {
      if (row.content_hash === hash) return 0;
      const ok = await this.send(`${url}/messages/${row.message_id}`, 'PATCH', payload);
      if (ok) { await this.db.query('update discord_posts set content_hash = $3, updated_at = now() where run_id = $1 and night = $2', [run.id, night, hash]); return 1; }
      // The message was deleted in Discord: post it again.
    } else if (!row && !force) {
      // First change of a new night: post only if something changed since the run's last post.
      const last = (await this.db.query('select content_hash from discord_posts where run_id = $1 order by posted_at desc limit 1', [run.id])).rows[0];
      if (last && last.content_hash === hash) return 0;
    }
    const msg = await this.send(`${url}?wait=true`, 'POST', payload);
    await this.db.query(
      `insert into discord_posts (run_id, night, message_id, content_hash) values ($1,$2,$3,$4)
         on conflict (run_id, night) do update set message_id = excluded.message_id, content_hash = excluded.content_hash, posted_at = now(), updated_at = now()`,
      [run.id, night, String(msg.id), hash]);
    return 1;
  }

  /** PATCH answers false when the message is gone (404); POST answers the new message. Other failures throw. */
  private async send(u: string, method: 'POST' | 'PATCH', payload: unknown): Promise<any> {
    const res = await this.fetchImpl(u, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
    if (method === 'PATCH' && res.status === 404) return false;
    if (res.status === 429) {
      const j: any = await res.json().catch(() => ({}));
      throw Object.assign(new Error('Discord asked to slow down; trying again shortly'), { retryAfterMs: Math.ceil(Number(j.retry_after ?? 5) * 1000) + 250 });
    }
    if (res.status === 401 || res.status === 403 || (method === 'POST' && res.status === 404)) throw new Error('Discord refused the webhook link (it may have been deleted). Paste a new one.');
    if (!res.ok) throw new Error(`Discord answered HTTP ${res.status}`);
    return method === 'POST' ? res.json() : true;
  }
}
