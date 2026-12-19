import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import * as R from '../src/runlog.js';
import { freshDb } from './helpers.js';

// Shared run log: hits sent in by the Whatnot Control Center.
const KEY = 'test-share-key-0123456789';
let db: Db, app: FastifyInstance;

async function boot(key: string | undefined) {
  if (key === undefined) delete process.env.RUNLOG_SHARE_KEY; else process.env.RUNLOG_SHARE_KEY = key;
  const config = { ...loadConfig({}), consolePasscode: 'pw' };
  const rehearsal = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: '', authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
  app = await buildApp({ db, config, fake: new FakeTikTokShop(), clients: { live: null, rehearsal } });
}
const send = (items: unknown[], key = KEY) => app.inject({ method: 'POST', url: '/api/remote/run-hits', headers: { 'x-share-key': key }, payload: { from: 'whatnot', items } });
const item = (id: number, o: Partial<R.RemoteHit> = {}) => ({ remoteId: `whatnot-${id}`, source: 'vip', division: 'AFC East', buyer: 'kim', hit: 'Bills Josh Allen auto /25', removed: false, version: 1, ...o });

beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await app?.close(); await db?.end(); delete process.env.RUNLOG_SHARE_KEY; });

describe('remote run log', () => {
  it('does not exist without a share key, and refuses a wrong key', async () => {
    await boot(undefined);
    expect((await send([item(1)])).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/remote/run-summary' })).statusCode).toBe(404);
    await app.close();
    await boot(KEY);
    expect((await send([item(1)], 'wrong-key-wrong-key-wrong')).statusCode).toBe(401);
    expect((await send([item(1)], '')).statusCode).toBe(401);
    // The passcode console stays locked.
    expect((await app.inject({ method: 'GET', url: '/api/runs', headers: { 'x-share-key': KEY } })).statusCode).toBe(401);
  });

  it('needs an open run, then adds, edits and removes hits idempotently', async () => {
    await boot(KEY);
    const r0 = await send([item(1)]);
    expect(r0.statusCode).toBe(409);
    expect(r0.json().error).toMatch(/No run is open/);

    await R.startRun(db, 't', { name: 'Run A', boxes: 50 });
    const r1 = await send([item(1), item(2, { source: 'dome', division: null, buyer: null, hit: 'Mahomes 1/1' }), item(3, { removed: true })]);
    expect(r1.statusCode).toBe(200);
    expect(r1.json().accepted).toEqual(['whatnot-1', 'whatnot-2', 'whatnot-3']);
    // Sending the same again adds nothing.
    await send([item(1)]);
    let st = (await R.getRunState(db)).active!;
    expect(st.singles.length).toBe(2);
    const vip = st.hitList.find((h) => h.kind === 'Whatnot VIP')!;
    expect(vip.team).toBe('BUF');
    // A VIP hit without a team name waits for a pick among that division's 4 teams.
    await send([item(5, { hit: 'Rookie patch auto' })]);
    const un = (await R.getRunState(db)).active!.unassigned.find((u) => u.text === 'Rookie patch auto')!;
    expect(un.options.sort()).toEqual(['BUF', 'MIA', 'NE', 'NYJ']);
    await send([item(5, { removed: true, version: 2 })]);
    expect(st.hitList.find((h) => h.kind === 'Whatnot dome')).toBeTruthy();

    // Edit (newer version) applies; an older copy arriving late does not undo it.
    await send([item(1, { hit: 'Stefon Diggs RPA', version: 3 })]);
    await send([item(1, { hit: 'old text', version: 2 })]);
    st = (await R.getRunState(db)).active!;
    expect(st.singles.find((s: any) => s.remote_id === 'whatnot-1').hit).toBe('Stefon Diggs RPA');

    // Removed on the Whatnot side.
    await send([item(1, { removed: true, version: 4 })]);
    st = (await R.getRunState(db)).active!;
    expect(st.singles.map((s: any) => s.remote_id)).toEqual(['whatnot-2']);

    const sum = (await app.inject({ method: 'GET', url: '/api/remote/run-summary', headers: { 'x-share-key': KEY } })).json();
    expect(sum.active.name).toBe('Run A');
    expect(sum.active.boxes).toBe(50);
    expect(sum.active.counts).toBeTruthy();
  });

  it('with two runs open, goes to the run the Divisionals tab is on', async () => {
    await boot(KEY);
    await R.startRun(db, 't', { name: 'Shield Stars', boxes: 100 });
    await R.startRun(db, 't', { name: 'Splash', boxes: 50 });
    const st0 = await R.getRunState(db);
    const shield = st0.open.find((r: any) => r.name === 'Shield Stars')!;
    await db.query('update board set divisions_run_id = $1 where id = 1', [shield.id]);
    expect((await send([item(1)])).statusCode).toBe(200);
    const st = await R.getRunState(db);
    expect(st.open.find((r: any) => r.name === 'Shield Stars')!.singles.length).toBe(1);
    expect(st.open.find((r: any) => r.name === 'Splash')!.singles.length).toBe(0);
    const sum = (await app.inject({ method: 'GET', url: '/api/remote/run-summary', headers: { 'x-share-key': KEY } })).json();
    expect(sum.active.name).toBe('Shield Stars');
  });

  it('rejects malformed hits', async () => {
    await boot(KEY);
    await R.startRun(db, 't', { name: 'Run', boxes: 10 });
    expect((await send([item(1, { division: 'Mars' } as any)])).statusCode).toBe(400);
    expect((await send([{ remoteId: 'x; drop', source: 'vip', version: 1 }])).statusCode).toBe(400);
    expect((await R.getRunState(db)).active!.singles.length).toBe(0);
  });
});
