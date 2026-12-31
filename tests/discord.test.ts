import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Db } from '../src/db.js';
import * as R from '../src/runlog.js';
import * as Dc from '../src/discord.js';
import { freshDb, expectUserError } from './helpers.js';

const HOOK = 'https://discord.com/api/webhooks/123456789/secret-token_ABC';

let db: Db;
let calls: { url: string; method: string; body: any }[];
let answer: (url: string, method: string) => Response | undefined;
let clock: Date;
let nextId: number;
const fakeFetch = (async (url: string, init: any) => {
  calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
  const special = answer(url, init.method);
  if (special) return special;
  return new Response(JSON.stringify(init.method === 'POST' ? { id: String(nextId++) } : {}), { status: 200 });
}) as unknown as typeof fetch;
const sync = () => new Dc.DiscordSync(db, 60000, fakeFetch, () => clock);
const text = (b: any) => JSON.stringify(b.embeds);

beforeEach(async () => {
  db = await freshDb();
  calls = []; answer = () => undefined; nextId = 1000;
  clock = new Date('2026-12-18T02:00:00Z'); // 8 PM Central, night of 17 Dec
});
afterEach(async () => { await db.end(); });

describe('run log in Discord', () => {
  it('only takes a Discord webhook link and never shows the secret part', async () => {
    await expectUserError(Dc.setDiscord(db, 't', { on: true, url: 'https://evil.example.com/api/webhooks/1/x' }), /Discord webhook/);
    await expectUserError(Dc.setDiscord(db, 't', { on: true }), /Paste the Discord webhook/);
    await Dc.setDiscord(db, 't', { on: true, url: HOOK + '?wait=true' });
    const s = await Dc.discordStatus(db);
    expect(s).toMatchObject({ on: true, hasUrl: true });
    expect(s.url).not.toContain('secret');
    expect(Dc.checkWebhookUrl('https://discordapp.com/api/webhooks/1/abc/')).toBe('https://discordapp.com/api/webhooks/1/abc');
  });

  it('posts one message per night and edits it as the run changes', async () => {
    const s = sync();
    await R.startRun(db, 't', { name: 'Fresh run Dec', boxes: 100 });
    await R.addSingle(db, 't', { hit: 'Josh Allen Dome **BLK @BUF', buyer: 'orod' });
    expect(await s.tick()).toBe(0); // off: nothing sent

    await Dc.setDiscord(db, 't', { on: true, url: HOOK });
    expect(await s.tick()).toBe(1);
    expect(calls[0]).toMatchObject({ method: 'POST', url: HOOK + '?wait=true' });
    const body = calls[0].body;
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.embeds[0].title).toContain('Fresh run Dec');
    expect(body.embeds[0].description).toContain('Boxes opened: 1 of 100');
    expect(body.embeds[0].fields.find((f: any) => f.name.includes('Black'))).toBeUndefined(); // the key shows gold, not black
    expect(body.embeds[0].fields.find((f: any) => f.name === '🟨 Gold').value).toBe('0'); // the only hit is a black bag
    expect(text(body)).toContain('Bills');
    const helmets = body.embeds[0].fields.find((f: any) => f.name === 'Helmets by team').value;
    expect(helmets.startsWith('ARI 0 · ATL 0')).toBe(true); // least to most, every team listed
    expect(helmets.endsWith('BUF 1')).toBe(true);
    expect(helmets.split(' · ')).toHaveLength(32);
    expect(text(body)).toContain('Josh Allen Dome \\\\*\\\\*BLK'); // markdown escaped
    expect(body.embeds[1].description).not.toContain('⬛'); // BLK already says black: no square on the hit
    expect(body.embeds[1].description).not.toContain('🟨'); // black bags get no gold square
    expect(text(body)).not.toContain('orod'); // buyer names stay off Discord
    expect(body.embeds.at(-1).footer.text).toContain('Thu, Dec 17');

    expect(await s.tick()).toBe(0); // nothing changed, nothing sent
    await R.setBoxesOpened(db, 't', { delta: 1 });
    clock = new Date(clock.getTime() + 60000);
    expect(await s.tick()).toBe(1);
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', url: HOOK + '/messages/1000' });
    expect(calls.at(-1)!.body.embeds[0].description).toContain('Boxes opened: 2 of 100');
    expect((await Dc.discordStatus(db)).lastOkAt).toBeTruthy();

    // Next day, nothing new: no new post. First change of the new night: a new message.
    clock = new Date('2026-12-19T01:00:00Z');
    expect(await s.tick()).toBe(0);
    await R.addSingle(db, 't', { hit: 'Patrick Mahomes Custom @KC' });
    await R.addSingle(db, 't', { hit: 'Travis Kelce SF @KC' });
    expect(await s.tick()).toBe(1);
    const hitsText = calls.at(-1)!.body.embeds[1].description;
    expect(hitsText).toContain('Patrick Mahomes Custom 🟪'); // purple: no gold
    expect(hitsText).toContain('Travis Kelce SF 🟨⚡'); // not black, purple, red or blue: gold
    expect(calls.at(-1)!.body.embeds[0].fields.find((f: any) => f.name === '🟨 Gold').value).toBe('1');
    expect(calls.at(-1)).toMatchObject({ method: 'POST' });
    expect(calls.at(-1)!.body.embeds.at(-1).footer.text).toContain('Fri, Dec 18');
    await R.setBoxesOpened(db, 't', { delta: 1 });
    await s.tick();
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', url: HOOK + '/messages/1001' });

    // Ending the run clears both nights' messages from Discord.
    await R.endRun(db, 't');
    expect(await s.tick()).toBe(2);
    expect(calls.slice(-2).map((c) => `${c.method} ${c.url}`).sort()).toEqual([`DELETE ${HOOK}/messages/1000`, `DELETE ${HOOK}/messages/1001`]);
    expect(await s.tick()).toBe(0);
  });

  it('posts again if the message was deleted, and "post now" starts a fresh one', async () => {
    const s = sync();
    await Dc.setDiscord(db, 't', { on: true, url: HOOK });
    await R.startRun(db, 't', { boxes: 50 });
    await s.tick();
    answer = (_u, m) => (m === 'PATCH' ? new Response('{}', { status: 404 }) : undefined);
    await R.setBoxesOpened(db, 't', { delta: 1 });
    expect(await s.tick()).toBe(1);
    expect(calls.map((c) => c.method)).toEqual(['POST', 'PATCH', 'POST']);
    answer = () => undefined;

    await Dc.forceDiscordPost(db, 't');
    expect(await s.tick()).toBe(1);
    expect(calls.at(-1)!.method).toBe('POST');
    await R.setBoxesOpened(db, 't', { delta: 1 });
    await s.tick();
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', url: HOOK + '/messages/1002' });
  });

  it('shows a failure on the Run log tab, backs off, and recovers', async () => {
    const s = sync();
    await Dc.setDiscord(db, 't', { on: true, url: HOOK });
    await R.startRun(db, 't', { boxes: 50 });
    answer = () => new Response(JSON.stringify({ retry_after: 2 }), { status: 429 });
    expect(await s.tick()).toBe(0);
    expect((await Dc.discordStatus(db)).error).toMatch(/slow down/);
    expect(await s.tick()).toBe(0); // waiting
    expect(calls).toHaveLength(1);
    (s as any).nextTry = 0;
    answer = () => new Response('{}', { status: 401 });
    await s.tick();
    expect((await Dc.discordStatus(db)).error).toMatch(/Paste a new one/);
    (s as any).nextTry = 0;
    answer = () => undefined;
    expect(await s.tick()).toBe(1);
    expect((await Dc.discordStatus(db)).error).toBeNull();
  });

  it('Splash posts Purple and SF only, other hits white; Shield Stars keeps every color', async () => {
    const B = await import('../src/boxbreak.js');
    const shield = await R.startRun(db, 't', { boxes: 100, name: 'Shield Stars' });
    const splash = await R.startRun(db, 't', { boxes: 50, name: 'Splash' });
    await R.setDiscordStyle(db, 't', splash.id, 'purple_sf');
    const kc = await B.assignTeam(db, 't', { team: 'KC', buyer: 'A', how: 'bought', price: 1 });
    await B.setHits(db, 't', kc.id, `Mahomes **BLK ~R${splash.id}, Kelce Custom SF ~R${splash.id}, Dawson #c ~R${splash.id}, Hunt Dual ~R${splash.id}, Allen #c`);
    const runs = (await db.query('select * from runs order by id')).rows;
    const render = async (run: any) => {
      const v = await R.runHits(db, run);
      return Dc.renderRunLog({ style: run.discord_style, name: run.name, boxes: run.boxes, opened: 0, ended: false, counts: v.counts, teamCounts: v.teamCounts, hitList: v.hitList }, '2026-12-18', new Date()).payload;
    };
    const sp = await render(runs.find((r: any) => r.id === splash.id));
    expect(sp.embeds[0].fields.slice(0, 3).map((f: any) => [f.name, f.value])).toEqual([['🟪 Purple', '1'], ['⚡ SF', '1'], ['All hits', '4']]);
    const hits = sp.embeds[1].description;
    expect(hits).toContain('Mahomes \\*\\*BLK ⬜');
    expect(hits).toContain('Kelce Custom SF 🟪⚡');
    expect(hits).toContain('Dawson ⬜');
    expect(hits).toContain('Hunt Dual ⬜');
    expect(hits).not.toMatch(/🟨|🟥|🟦/);
    const sh = await render(runs.find((r: any) => r.id === shield.id));
    expect(sh.embeds[0].fields.map((f: any) => f.name)).toContain('🟦 Blue');
    expect(sh.embeds[1].description).toContain('Allen 🟦');
  });

  it('keeps a long run inside Discord\'s size limits', async () => {
    const s = sync();
    await Dc.setDiscord(db, 't', { on: true, url: HOOK });
    await R.startRun(db, 't', { boxes: 100 });
    const teams = ['BUF', 'KC', 'DAL', 'SF', 'GB', 'PHI', 'DET', 'BAL'];
    const rows = Array.from({ length: 400 }, (_, i) => `OWNER${i}\t${teams[i % 8]}\tSome Long Player Name Number ${i} Custom Paint 1/1`).join('\n');
    await R.importRunPaste(db, 't', rows);
    await s.tick();
    const b = calls[0].body;
    const size = b.embeds.reduce((n: number, e: any) => n + (e.title ?? '').length + (e.description ?? '').length + (e.footer?.text ?? '').length
      + (e.fields ?? []).reduce((m: number, f: any) => m + f.name.length + f.value.length, 0), 0);
    expect(size).toBeLessThan(6000);
    expect(b.embeds[1].description.length).toBeLessThan(4096);
    expect(b.embeds[1].description).toMatch(/and \d+ more hits/);
    expect(b.embeds[0].fields.find((f: any) => f.name === 'All hits').value).toBe('400');
  });

  it('clears an ended run from Discord on its own, keeps the open run and the app history', async () => {
    const s = sync();
    await Dc.setDiscord(db, 't', { on: true, url: HOOK });
    const a = await R.startRun(db, 't', { name: 'Old run', boxes: 12 });
    const b2 = await R.startRun(db, 't', { name: 'New run', boxes: 50 });
    await s.tick(); // messages 1000 (old) and 1001 (new)
    await R.endRun(db, 't', a.id);
    answer = (u, m) => (m === 'DELETE' && u.endsWith('/1000') ? new Response('{}', { status: 404 }) : undefined); // already deleted by hand
    expect(await s.tick()).toBe(1);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual([HOOK + '/messages/1000']);
    expect((await Dc.discordStatus(db)).endedPosts).toBe(0);
    expect((await R.getRunState(db)).past.map((p: any) => p.name)).toContain('Old run'); // still in the app

    // The ended run is never posted again; the open run keeps updating its own message.
    answer = () => undefined;
    const n = calls.length;
    await R.addSingle(db, 't', { hit: 'Travis Kelce @KC', runId: b2.id });
    await s.tick();
    expect(calls.slice(n).map((c) => `${c.method} ${c.url}`)).toEqual([`PATCH ${HOOK}/messages/1001`]);
  });

  it('keeps trying to clear when Discord fails, and the button clears what is left', async () => {
    const s = sync();
    await Dc.setDiscord(db, 't', { on: true, url: HOOK });
    await R.startRun(db, 't', { boxes: 12 });
    await s.tick();
    await R.endRun(db, 't');
    answer = (_u, m) => (m === 'DELETE' ? new Response('{}', { status: 500 }) : undefined);
    expect(await s.tick()).toBe(0);
    expect((await Dc.discordStatus(db)).error).toMatch(/Could not clear 1/);
    expect((await Dc.discordStatus(db)).endedPosts).toBe(1);
    answer = () => undefined;
    expect(await Dc.clearEndedPosts(db, 't', fakeFetch, async () => {})).toEqual({ cleared: 1, failed: 0 });
    expect((await Dc.discordStatus(db)).endedPosts).toBe(0);
  });
});
