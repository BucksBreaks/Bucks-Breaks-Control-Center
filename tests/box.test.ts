import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import * as B from '../src/boxbreak.js';
import { FakeTikTokShop, FAKE_CREDENTIALS, FAKE_TEAM_PRODUCT, FAKE_TEAM_SKUS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { OrderPoller } from '../src/tiktok/poller.js';
import { StockPuller } from '../src/tiktok/puller.js';
import { OverlaySync } from '../src/overlay.js';
import { matchTeam, TEAMS } from '../src/teams.js';
import { freshDb, D, rounds, fillRound, expectUserError } from './helpers.js';

let db: Db, fake: FakeTikTokShop, server: FastifyInstance, client: TikTokClient, poller: OrderPoller, puller: StockPuller;

beforeEach(async () => {
  db = await freshDb();
  fake = new FakeTikTokShop();
  server = Fastify();
  fake.register(server);
  await server.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(server.server.address() as any).port}/fake-tiktok`;
  client = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: base, authBase: base, seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
  poller = new OrderPoller(db, { live: null, rehearsal: client }, 50);
  puller = new StockPuller(db, { live: null, rehearsal: client });
  await E.setTikTokMode(db, 't', 'rehearsal');
});
afterEach(async () => { await server.close(); await db.end(); });

const useListing = async () => B.setTeamListing(db, 't', await B.readTeamListing(client, FAKE_TEAM_PRODUCT, 'rehearsal'));
const team = async (abbr: string) => (await B.getBoxState(db)).teams.find((t) => t.abbr === abbr)!;
const teamSku = (abbr: string) => FAKE_TEAM_SKUS.find((t) => t.abbr === abbr)!.id;
const balance = async (buyer: string) => Number((await db.query('select coalesce(sum(amount),0) b from credit_entries where buyer_key = $1', [buyer.toLowerCase()])).rows[0].b);
const entriesOf = async (name: string) => (await B.computeEntries(db)).rows.find((r) => r.key === name.toLowerCase())?.total ?? 0;

describe('team names', () => {
  it('matches the ways teams are written, and refuses to guess', () => {
    expect(matchTeam('Buffalo Bills')?.abbr).toBe('BUF');
    expect(matchTeam('Bills')?.abbr).toBe('BUF');
    expect(matchTeam('KC')?.abbr).toBe('KC');
    expect(matchTeam('Cheifs')?.abbr).toBe('KC');
    expect(matchTeam('Buccs')?.abbr).toBe('TB');
    expect(matchTeam('San Francisco 49ers')?.abbr).toBe('SF');
    expect(matchTeam('Green Bay')?.abbr).toBe('GB');
    expect(matchTeam('New York')).toBeNull(); // Jets or Giants: never guess
    expect(matchTeam('Los Angeles')).toBeNull();
    expect(matchTeam('Bills / Jets')).toBeNull();
    expect(matchTeam('')).toBeNull();
    for (const t of TEAMS) expect(matchTeam(`${t.city} ${t.name}`)?.abbr).toBe(t.abbr);
  });
});

describe('box-break team listing (read-only)', () => {
  it('finds the team listing, maps all 32 SKUs to teams with prices, and writes nothing', async () => {
    const list = await B.searchTeamListings(client);
    expect(list.map((l) => l.productId)).toEqual([FAKE_TEAM_PRODUCT]); // the 5 suppy listings are left out
    const l = await B.readTeamListing(client, `https://seller-us.tiktok.com/product/edit/${FAKE_TEAM_PRODUCT}?x=1`, 'rehearsal');
    expect(l.problems).toEqual([]);
    expect(l.teams).toHaveLength(32);
    expect(l.teams.find((t) => t.abbr === 'KC')).toMatchObject({ skuId: teamSku('KC'), price: 120 });
    expect(l.teams.find((t) => t.abbr === 'NYJ')!.price).toBe(40);
    expect(fake.writes).toHaveLength(0);
    await expectUserError(B.readTeamListing(client, '1732587204315025756', 'rehearsal'), /suppy listings/);
  });
});

describe('team board', () => {
  it('Main winner uses credit toward a team: shows money due or credit left; removal refunds', async () => {
    await useListing();
    await E.adjustCredit(db, 't', { buyer: 'Orod', amount: 100, direction: 'add', reason: 'main_win' });
    const r = await B.assignTeam(db, 't', { team: 'KC', buyer: 'orod', how: 'suppy' });
    expect(r).toMatchObject({ price: 120, creditUsed: 100, due: 20, leftover: 0 });
    expect(await balance('Orod')).toBe(0);

    await E.adjustCredit(db, 't', { buyer: 'Rob', amount: 150, direction: 'add', reason: 'main_win' });
    const r2 = await B.assignTeam(db, 't', { team: 'NYJ', buyer: 'Rob', how: 'suppy' });
    expect(r2).toMatchObject({ price: 40, creditUsed: 40, due: 0, leftover: 110 });

    // Never two owners.
    await expectUserError(B.assignTeam(db, 't', { team: 'KC', buyer: 'Someone', how: 'bought', payment: 'offplatform' }), /already belong to orod/);
    const kc = await team('KC');
    expect(kc.sale).toMatchObject({ buyer: 'orod', kind: 'suppy', creditUsed: 100, due: 20 });
    await B.removeTeam(db, 't', kc.sale!.id);
    expect(await balance('Orod')).toBe(100);
    expect((await team('KC')).sale).toBeNull();
  });

  it('hits, price override, new box break keeps history out of the board', async () => {
    await useListing();
    const { id } = await B.assignTeam(db, 't', { team: 'DAL', buyer: 'Cam', how: 'bought', payment: 'offplatform', price: 70 });
    await B.setHits(db, 't', id, 'CeeDee Lamb auto');
    expect((await team('DAL')).sale).toMatchObject({ price: 70, hits: 'CeeDee Lamb auto', due: 0 });
    await B.newBoxBreak(db, 't');
    expect((await team('DAL')).sale).toBeNull();
    expect(await entriesOf('Cam')).toBe(20); // the night's entries keep counting
    await B.assignTeam(db, 't', { team: 'DAL', buyer: 'Other', how: 'bought', payment: 'other' });
  });

  it('works without a listing (price typed in)', async () => {
    await expectUserError(B.assignTeam(db, 't', { team: 'DAL', buyer: 'Cam', how: 'bought' }), /price/);
    await B.assignTeam(db, 't', { team: 'DAL', buyer: 'Cam', how: 'bought', price: 55 });
    expect((await team('DAL')).sale!.price).toBe(55);
  });
});

describe('team orders from TikTok', () => {
  it('a paid team order fills the team once; another buyer is never written over', async () => {
    await useListing();
    fake.createOrder({ skuId: teamSku('BUF'), buyer: 'Mossy' });
    await poller.tick(); await poller.tick();
    expect((await team('BUF')).sale).toMatchObject({ buyer: 'Mossy', kind: 'tiktok', price: 110, fromTikTok: true });
    expect((await db.query(`select count(*)::int n from team_sales where team = 'BUF'`)).rows[0].n).toBe(1);

    // Typed in for someone else, then a TikTok order arrives for the same team: alert, no overwrite.
    await B.assignTeam(db, 't', { team: 'PHI', buyer: 'Hand', how: 'bought', payment: 'offplatform' });
    fake.createOrder({ skuId: teamSku('PHI'), buyer: 'Late' });
    await poller.tick();
    expect((await team('PHI')).sale!.buyer).toBe('Hand');
    const alerts = (await E.getState(db)).alerts;
    expect(alerts.some((a: any) => a.kind === 'conflict' && /Eagles already belong to Hand/.test(a.message))).toBe(true);

    // Typed in for the same person first: the order is attached, not duplicated.
    await B.assignTeam(db, 't', { team: 'SF', buyer: 'Rob', how: 'bought', payment: 'offplatform' });
    fake.createOrder({ skuId: teamSku('SF'), buyer: 'rob' });
    await poller.tick();
    expect((await team('SF')).sale).toMatchObject({ buyer: 'rob', kind: 'tiktok' });
  });

  it('a cancelled team order is flagged, never removed by itself', async () => {
    await useListing();
    const o = fake.createOrder({ skuId: teamSku('GB'), buyer: 'Chachi' });
    await poller.tick();
    fake.cancel(o.id);
    await poller.tick();
    expect((await team('GB')).sale).toMatchObject({ buyer: 'Chachi', flag: expect.stringMatching(/cancelled/) });
  });

  it('team orders are ignored when the listing was read in a different mode', async () => {
    await useListing();
    await db.query(`update board set team_listing = jsonb_set(team_listing, '{mode}', '"live"')`);
    fake.createOrder({ skuId: teamSku('BUF'), buyer: 'Mossy' });
    await poller.tick();
    expect((await team('BUF')).sale).toBeNull();
  });
});

describe('team stock pull (only ever 0)', () => {
  it('a team given out by hand goes to 0 on TikTok; other teams and TikTok-bought teams are not touched', async () => {
    await useListing();
    await E.setAutoPull(db, 't', true);
    await B.assignTeam(db, 't', { team: 'DET', buyer: 'Kadie', how: 'bought', payment: 'offplatform' });
    fake.createOrder({ skuId: teamSku('BUF'), buyer: 'Mossy' });
    await poller.tick();
    await puller.tick();
    expect(fake.stock.get(teamSku('DET'))).toBe(0);
    expect(fake.stock.get(teamSku('BAL'))).toBe(1);
    expect(fake.writes.every((w) => w.quantity === 0)).toBe(true);
    expect(fake.writes.map((w) => w.skuId)).toEqual([teamSku('DET')]);
    expect((await team('DET')).sale!.stockDone).toBe(true);
  });

  it('a failed pull shows on the team and retries', async () => {
    await useListing();
    await E.setAutoPull(db, 't', true);
    fake.faults.failNext = 1;
    await B.assignTeam(db, 't', { team: 'DET', buyer: 'Kadie', how: 'bought', payment: 'offplatform' });
    await puller.tick();
    expect((await team('DET')).sale!.stockError).toMatch(/TikTok error/);
    await db.query('update team_sales set stock_next_try = now()');
    await puller.tick();
    expect((await team('DET')).sale).toMatchObject({ stockDone: true, stockError: null });
  });
});

describe('giveaway entries', () => {
  it('L3 = 1, L2 = 3, L1 = 10, team = 20; credit and off-platform count; moving up and Main-credit teams do not', async () => {
    await useListing();
    await E.openRound(db, 't', 'L3', '1-1-0');
    await E.openRound(db, 't', 'L2', '1-1-1');
    await E.openRound(db, 't', 'L1', '3');
    let L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    const L1 = (await rounds(db, 'L1')).current!;
    await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D('AFC East') });
    await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D('AFC West') });
    // Rob buys 2 L3 spots (credit + off platform) and 1 TikTok L2 spot; Ardye buys L1 off platform.
    await E.addManualClaim(db, 't', { roundId: L3.id, division: D('AFC North'), buyer: 'Rob', payment: 'credit', amount: 10 });
    await E.addManualClaim(db, 't', { roundId: L3.id, division: D('AFC South'), buyer: 'ROB', payment: 'offplatform', amount: 10 });
    await fillRound(db, L3.id, 'x');
    fake.createOrder({ skuId: fake.skuFor('L2', '1-1-1', 'NFC East'), buyer: 'Rob' });
    await poller.tick();
    await E.addManualClaim(db, 't', { roundId: L1.id, division: D('NFC West'), buyer: 'Ardye', payment: 'offplatform' });
    expect(await entriesOf('Rob')).toBe(1 + 1 + 3);
    expect(await entriesOf('Ardye')).toBe(10);

    // Rob wins both L3 cards and moves up to L2: no extra entries.
    await E.setCard(db, 't', { roundId: L3.id, cardNo: 1, division: D('AFC North') });
    await E.setCard(db, 't', { roundId: L3.id, cardNo: 2, division: D('AFC South') });
    await E.completeRound(db, 't', L3.id);
    expect((await rounds(db, 'L2')).current!.spots[D('AFC East')].claim!.kind).toBe('transfer');
    expect(await entriesOf('Rob')).toBe(5);

    // Teams: bought outright = 20 (TikTok or by hand), won with Main credit = 0.
    fake.createOrder({ skuId: teamSku('LV'), buyer: 'Rob' });
    await poller.tick();
    await B.assignTeam(db, 't', { team: 'SF', buyer: 'Rob', how: 'bought', payment: 'credit' });
    await B.assignTeam(db, 't', { team: 'JAX', buyer: 'Rob', how: 'suppy' });
    expect(await entriesOf('Rob')).toBe(5 + 20 + 20);

    // Removed spots stop counting; manual adjustments do count.
    const x0 = (await rounds(db, 'L1')).current!.spots[D('NFC West')].claim!;
    await E.removeClaim(db, 't', x0.id);
    expect(await entriesOf('Ardye')).toBe(0);
    await B.adjustEntries(db, 't', { buyer: 'Ardye', entries: 2, note: 'helmet buyback' });
    expect(await entriesOf('Ardye')).toBe(2);
    await expectUserError(B.adjustEntries(db, 't', { buyer: 'Ardye', entries: 1.5 }), /whole number/);

    // A new count starts from zero.
    await B.startNewCount(db, 't');
    expect((await B.computeEntries(db)).rows).toEqual([]);
  });

  it('draws are weighted by entries, saved with their list, and skip earlier winners', async () => {
    await B.adjustEntries(db, 't', { buyer: 'Big', entries: 90 });
    await B.adjustEntries(db, 't', { buyer: 'Small', entries: 10 });
    let big = 0;
    for (let i = 0; i < 400; i++) if ((await B.drawWinner(db, 't', { excludePrevious: false })).winner === 'Big') big++;
    expect(big).toBeGreaterThan(320); // ~90%
    expect(big).toBeLessThan(400);
    await db.query('delete from giveaway_draws');
    const first = await B.drawWinner(db, 't');
    const second = await B.drawWinner(db, 't');
    expect(second.winner).not.toBe(first.winner);
    await expectUserError(B.drawWinner(db, 't'), /Nobody/);
    const saved = (await db.query('select snapshot from giveaway_draws order by id limit 1')).rows[0].snapshot;
    expect(saved.pool).toEqual([{ name: 'Big', entries: 90 }, { name: 'Small', entries: 10 }]);
    expect(saved.ticket).toBeGreaterThanOrEqual(1);
  });

  it('CSV export never lets a name run as a spreadsheet formula', async () => {
    await B.adjustEntries(db, 't', { buyer: '=HYPERLINK("x")', entries: 3 });
    const csv = await B.entriesCsv(db);
    expect(csv).toContain(`"'=HYPERLINK(""x"")",3`);
  });
});

describe('stream overlay (32-team board)', () => {
  it('crosses off owned teams, clears open ones, and recovers after the overlay is unreachable', async () => {
    const got: any[] = [];
    let fail = 0;
    const fb = Fastify();
    fb.patch('/boards/room/teamBreakSold.json', async (req, reply) => {
      if (fail > 0) { fail--; return reply.code(503).send({}); }
      got.push(req.body); return req.body;
    });
    await fb.listen({ port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${(fb.server.address() as any).port}/boards/room/teamBreakSold`;
    try {
      await expectUserError(B.setOverlay(db, 't', { on: true, url: 'https://evil.example.com/x' }), /Firebase/);
      expect(B.checkOverlayUrl(B.DEFAULT_OVERLAY_URL + '.json')).toBe(B.DEFAULT_OVERLAY_URL);
      await B.setOverlay(db, 't', { on: true, url }, true);
      const sync = new OverlaySync(db, 50);
      await B.assignTeam(db, 't', { team: 'KC', buyer: 'A', how: 'bought', price: 1 });
      expect(await sync.tick()).toBe(true);
      expect(got.at(-1)).toMatchObject({ KC: true, BUF: null });
      expect(Object.keys(got.at(-1))).toHaveLength(32);
      expect(await sync.tick()).toBe(false); // nothing changed, nothing sent

      fail = 1;
      await B.assignTeam(db, 't', { team: 'BUF', buyer: 'B', how: 'bought', price: 1 });
      expect(await sync.tick()).toBe(false);
      expect((await B.getBoxState(db)).overlay.error).toMatch(/503/);
      (sync as any).nextTry = 0;
      expect(await sync.tick()).toBe(true);
      expect(got.at(-1)).toMatchObject({ KC: true, BUF: true });

      await B.newBoxBreak(db, 't');
      await sync.tick();
      expect(Object.values(got.at(-1)).every((v) => v === null)).toBe(true);

      await B.setOverlay(db, 't', { on: false });
      await B.assignTeam(db, 't', { team: 'KC', buyer: 'A', how: 'bought', price: 1 });
      const n = got.length;
      await sync.tick();
      expect(got.length).toBe(n); // switched off: never writes
    } finally { await fb.close(); }
  });
});
