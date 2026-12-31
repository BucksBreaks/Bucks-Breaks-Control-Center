import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import * as B from '../src/boxbreak.js';
import { FakeTikTokShop, FAKE_CREDENTIALS, FAKE_TEAM_PRODUCT, FAKE_TEAM_SKUS, FAKE_DIV_PRODUCT, FAKE_DIV_SKUS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { OrderPoller } from '../src/tiktok/poller.js';
import { StockPuller } from '../src/tiktok/puller.js';
import { OverlaySync, overlayName } from '../src/overlay.js';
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
    // Codes and names land on the same team, for grouping the run log by team.
    for (const t of TEAMS) {
      expect(matchTeam(t.abbr)?.abbr).toBe(t.abbr);
      expect(matchTeam(t.name)?.abbr).toBe(t.abbr);
      expect(matchTeam(`${t.abbr} Some Player`)?.abbr).toBe(t.abbr);
    }
    expect(matchTeam('GB Jordan Love')?.abbr).toBe('GB');
    expect(matchTeam('JAC')?.abbr).toBe('JAX');
    expect(matchTeam('WSH Jayden Daniels')?.abbr).toBe('WAS');
    expect(matchTeam('Brock Purdy Custom SF')).toBeNull(); // SF at the end is speedflex, not the 49ers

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
    expect(list.map((l) => l.productId)).toEqual([FAKE_TEAM_PRODUCT, FAKE_DIV_PRODUCT]); // the 5 suppy listings are left out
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

  it('payment can be changed after a team is reserved: credit goes back or is taken, owner never changes (Bailey, 7 Dec)', async () => {
    await useListing();
    await E.adjustCredit(db, 't', { buyer: 'Orod', amount: 100, direction: 'add', reason: 'main_win' });
    const { id } = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Orod', how: 'suppy' });
    expect(await balance('Orod')).toBe(0);
    expect(await entriesOf('Orod')).toBe(0); // Main credit team: no entries
    // Actually paid off-platform: credit goes back, entries count, nothing owed.
    const r = await B.setTeamPayment(db, 't', id, { how: 'offplatform' });
    expect(r).toMatchObject({ price: 120, creditUsed: 0, due: 0, leftover: null });
    expect(await balance('Orod')).toBe(100);
    expect((await team('KC')).sale).toMatchObject({ buyer: 'Orod', kind: 'manual', payment: 'offplatform', creditUsed: 0, due: 0 });
    expect(await entriesOf('Orod')).toBe(20);
    // Back to credit at a new price: takes it again.
    const r2 = await B.setTeamPayment(db, 't', id, { how: 'credit', price: 90 });
    expect(r2).toMatchObject({ price: 90, creditUsed: 90, due: 0, leftover: 10 });
    expect(await balance('Orod')).toBe(10);
    // Credit to credit again (e.g. price fix) does not take twice.
    await B.setTeamPayment(db, 't', id, { how: 'suppy', price: 90 });
    expect(await balance('Orod')).toBe(10);
    expect((await team('KC')).sale).toMatchObject({ kind: 'suppy', creditUsed: 90 });
    await expectUserError(B.setTeamPayment(db, 't', id, { how: 'bitcoin' }), /Pick how they paid/);
    // Clearing after a change refunds exactly what is used now.
    await B.removeTeam(db, 't', id);
    expect(await balance('Orod')).toBe(100);
    await expectUserError(B.setTeamPayment(db, 't', id, { how: 'other' }), /already cleared/);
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

  it('the last break stays on the tab for hits and the hits card while the next one sells', async () => {
    await useListing();
    expect((await B.getBoxState(db)).prev).toBeNull();
    const a = await B.assignTeam(db, 't', { team: 'GB', buyer: 'Cam', how: 'bought', payment: 'offplatform', price: 70 });
    await B.assignTeam(db, 't', { team: 'DAL', buyer: 'Jo', how: 'bought', payment: 'offplatform', price: 60 });
    await B.newBoxBreak(db, 't');
    // The next break sells the same teams; the last one keeps its owners and takes hits.
    const b = await B.assignTeam(db, 't', { team: 'GB', buyer: 'New', how: 'bought', payment: 'offplatform', price: 50 });
    await B.setHits(db, 't', a.id, 'Jordan Love auto');
    let s = await B.getBoxState(db);
    expect(s.teams.find((t) => t.abbr === 'GB')!.sale!.buyer).toBe('New');
    expect(s.prev!.items.map((t: any) => [t.abbr, t.sale.buyer, t.sale.hits])).toEqual([['GB', 'Cam', 'Jordan Love auto'], ['DAL', 'Jo', null]]);
    expect(s.div.prev).toBeNull();
    // Starting another break makes the one that just sold the last break.
    await new Promise((r) => setTimeout(r, 5));
    await B.newBoxBreak(db, 't');
    s = await B.getBoxState(db);
    expect(s.prev!.items.map((t: any) => t.sale.id)).toEqual([b.id]);
    // Done with it: off the tab, still archived with its hits; the next break shows again.
    await B.closeLastBreak(db, 't');
    expect((await B.getBoxState(db)).prev).toBeNull();
    expect((await db.query('select status, hits from team_sales where id = $1', [a.id])).rows[0]).toEqual({ status: 'archived', hits: 'Jordan Love auto' });
    await B.assignTeam(db, 't', { team: 'KC', buyer: 'Z', how: 'bought', payment: 'other', price: 1 });
    await new Promise((r) => setTimeout(r, 5));
    await B.newBoxBreak(db, 't');
    expect((await B.getBoxState(db)).prev!.items.map((t: any) => t.abbr)).toEqual(['KC']);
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
      expect(got.at(-1)).toMatchObject({ KC: 'A', BUF: null });
      expect(Object.keys(got.at(-1))).toHaveLength(32);
      expect(await sync.tick()).toBe(false); // nothing changed, nothing sent

      fail = 1;
      await B.assignTeam(db, 't', { team: 'BUF', buyer: 'B', how: 'bought', price: 1 });
      expect(await sync.tick()).toBe(false);
      expect((await B.getBoxState(db)).overlay.error).toMatch(/503/);
      (sync as any).st.teams.nextTry = 0;
      expect(await sync.tick()).toBe(true);
      expect(got.at(-1)).toMatchObject({ KC: 'A', BUF: 'B' });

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

describe('divisional helmet breaks', () => {
  const useDivListing = async () => B.setTeamListing(db, 't', await B.readTeamListing(client, FAKE_DIV_PRODUCT, 'rehearsal', 'divisions'), 'divisions');
  const div = async (name: string) => (await B.getBoxState(db)).div.items.find((d) => d.name === name)!;
  const divSku = (name: string) => FAKE_DIV_SKUS.find((d) => d.abbr === name)!.id;

  it('reads the divisional listing (8 divisions, one price) and keeps it apart from the team listing', async () => {
    expect(B.matchDivision('AFC EAST DIVISION')).toBe('AFC East');
    expect(B.matchDivision('nfc-west')).toBe('NFC West');
    expect(B.matchDivision('AFC')).toBeNull();
    expect(B.matchDivision('AFC / NFC East')).toBeNull();
    const l = await B.readTeamListing(client, FAKE_DIV_PRODUCT, 'rehearsal', 'divisions');
    expect(l.problems).toEqual([]);
    expect(l.teams.map((t) => t.abbr)).toEqual(['AFC East', 'AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West']);
    expect(new Set(l.teams.map((t) => t.price))).toEqual(new Set([150]));
    await useDivListing();
    await expectUserError(B.setTeamListing(db, 't', await B.readTeamListing(client, FAKE_DIV_PRODUCT, 'rehearsal', 'teams'), 'teams'), /already used on the Divisionals tab/);
  });

  it('divisions and teams are separate boards: same buyer, credit, TikTok orders, no giveaway entries', async () => {
    await useListing();
    await useDivListing();
    await E.adjustCredit(db, 't', { buyer: 'Orod', amount: 200, direction: 'add', reason: 'main_win' });
    // Main credit rolled over onto a divisional spot.
    const r = await B.assignTeam(db, 't', { kind: 'divisions', team: 'AFC East', buyer: 'Orod', how: 'bought', payment: 'credit' });
    expect(r).toMatchObject({ price: 150, creditUsed: 150, due: 0, leftover: 50 });
    // The Bills on the team board are still open: different board.
    expect((await team('BUF')).sale).toBeNull();
    await B.assignTeam(db, 't', { team: 'BUF', buyer: 'Mossy', how: 'bought', payment: 'offplatform' });
    await expectUserError(B.assignTeam(db, 't', { kind: 'divisions', team: 'AFC East', buyer: 'X', how: 'bought', payment: 'other' }), /AFC East already belongs to Orod/);

    // TikTok divisional order fills the divisional board only.
    fake.createOrder({ skuId: divSku('NFC North'), buyer: 'Kadie' });
    await poller.tick();
    expect((await div('NFC North')).sale).toMatchObject({ buyer: 'Kadie', kind: 'tiktok', price: 150 });
    expect((await team('CHI')).sale).toBeNull();

    // Giveaway: only multi-box team purchases count.
    expect(await entriesOf('Orod')).toBe(0);
    expect(await entriesOf('Kadie')).toBe(0);
    expect(await entriesOf('Mossy')).toBe(20);

    // Auto-pull: a hand-given division goes to 0 on the divisional listing.
    await E.setAutoPull(db, 't', true);
    await puller.tick();
    expect(fake.stock.get(divSku('AFC East'))).toBe(0);
    expect(fake.stock.get(divSku('AFC West'))).toBe(1);

    // Starting the next divisional break leaves the team board alone.
    await B.newBoxBreak(db, 't', 'divisions');
    expect((await div('AFC East')).sale).toBeNull();
    expect((await team('BUF')).sale!.buyer).toBe('Mossy');
    const csv = await B.teamsCsv(db, 'teams');
    expect(csv).toContain('Buffalo Bills,Mossy');
  });

  it('the division board crosses off all 4 teams of a taken division; the team board is synced separately', async () => {
    const got: Record<string, any[]> = { teams: [], sold: [] };
    const fb = Fastify();
    fb.patch('/boards/room/teamBreakSold.json', async (req) => { got.teams.push(req.body); return req.body; });
    fb.patch('/boards/room/sold.json', async (req) => { got.sold.push(req.body); return req.body; });
    await fb.listen({ port: 0, host: '127.0.0.1' });
    const root = `http://127.0.0.1:${(fb.server.address() as any).port}/boards/room`;
    try {
      await B.setOverlay(db, 't', { on: true, url: root + '/teamBreakSold' }, true);
      await B.setOverlay(db, 't', { kind: 'divisions', on: true, url: root + '/sold' }, true);
      expect((await B.getBoxState(db)).div.overlay).toMatchObject({ on: true, url: root + '/sold' });
      const sync = new OverlaySync(db, 50);
      await B.assignTeam(db, 't', { kind: 'divisions', team: 'NFC North', buyer: 'A', how: 'bought', price: 1 });
      await B.assignTeam(db, 't', { team: 'KC', buyer: 'B', how: 'bought', price: 1 });
      expect(await sync.tick()).toBe(true);
      expect(got.sold.at(-1)).toMatchObject({ CHI: 'A', DET: 'A', GB: 'A', MIN: 'A', KC: null, BUF: null });
      expect(got.teams.at(-1)).toMatchObject({ KC: 'B', CHI: null });
    } finally { await fb.close(); }
  });

  it('sends a tidy one-line buyer name, or true when there is none', () => {
    expect(overlayName('  Card\nKing   88 ')).toBe('Card King 88');
    expect(overlayName('x'.repeat(40))).toBe('x'.repeat(30));
    expect(overlayName('')).toBe(true);
    expect(overlayName(null)).toBe(true);
  });

  it('upgrades a database from the version that is live now without losing the one-owner rule', async () => {
    const { migrate } = await import('../src/db.js');
    await db.query('drop index if exists team_sales_one_owner_per_board');
    await db.query(`create unique index team_sales_one_owner on team_sales(team) where status = 'active'`);
    await migrate(db);
    await migrate(db);
    const idx = (await db.query(`select indexname from pg_indexes where tablename = 'team_sales' order by 1`)).rows.map((r) => r.indexname);
    expect(idx).toContain('team_sales_one_owner_per_board');
    expect(idx).not.toContain('team_sales_one_owner');
    // Same code can be owned once per board (BUF team vs no clash with divisions), never twice on one board.
    await B.assignTeam(db, 't', { team: 'BUF', buyer: 'A', how: 'bought', price: 1 });
    await expect(db.query(`insert into team_sales (team, buyer, kind, board) values ('BUF','B','manual','teams')`)).rejects.toThrow(/duplicate key/);
  });
});

describe('run log (50/100 box runs across breaks)', () => {
  it('counts black, purple, SF and blue from divisional hits and singles; a custom SF counts twice', async () => {
    const R = await import('../src/runlog.js');
    const { parseHits, tally } = await import('../src/hits.js');
    expect(tally(parseHits('Kurt Warner Custom SF, Julian Edelman **BLK, Patrick Mahomes #c, Herbert/Hampton dual, Faulk/Warner/Vermeil script, CeeDee Lamb 1/1'))).toEqual({ hits: 6, black: 1, purple: 2, multi: 2, sf: 1, blue: 1 });
    expect(parseHits('Herbert/Hampton dual')[0]).toMatchObject({ multi: true, paint: false, chaser: false });
    expect(parseHits('CeeDee Lamb Fanatics 1/1')[0]).toMatchObject({ paint: true, multi: false }); // 1/1s come with purple paper; and 1/1 is not a multi
    expect(parseHits('Steve Young Fanatics 1/1 #p')[0]).toMatchObject({ text: 'Steve Young Fanatics 1/1', paint: true, multi: false, chaser: false, explicit: true });

    // Before a run: nothing is counted, singles are refused.
    const before = await B.assignTeam(db, 't', { kind: 'divisions', team: 'AFC East', buyer: 'Old', how: 'bought', price: 1 });
    await B.setHits(db, 't', before.id, 'Old hit **BLK');
    await expectUserError(R.addSingle(db, 't', { hit: 'x' }), /Start a run/);

    await R.startRun(db, 't', { boxes: 100, name: 'Fresh run' });
    const a = await B.assignTeam(db, 't', { kind: 'divisions', team: 'AFC West', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', a.id, 'Kurt Warner Custom SF, Bo Nix **BLK');
    const tm = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', tm.id, 'Mahomes **BLK'); // multi-box team hits count too
    await R.addSingle(db, 't', { hit: 'Emmitt Smith Dome #c', buyer: 'Bad Santa' });
    await R.addSingle(db, 't', { hit: 'Barry Sanders Paint SF' });
    await R.setBoxesOpened(db, 't', { delta: 1 });
    await R.setBoxesOpened(db, 't', { delta: 1 });
    await expectUserError(R.setBoxesOpened(db, 't', { value: 101 }), /between 0 and 100/);

    // Runs span breaks: starting the next divisional break keeps the run's hits.
    await B.newBoxBreak(db, 't', 'divisions');
    let s = await R.getRunState(db);
    expect(s.active).toMatchObject({ name: 'Fresh run', boxes: 100, opened: 7 }); // 5 hits + 2 by hand
    expect(s.active!.counts).toEqual({ hits: 5, black: 2, purple: 2, multi: 0, sf: 2, blue: 1 });

    const single = s.active!.singles.find((x: any) => x.hit.startsWith('Barry'))!;
    await R.updateSingle(db, 't', single.id, { remove: true });
    await R.endRun(db, 't');
    s = await R.getRunState(db);
    expect(s.active).toBeNull();
    expect(s.past[0].counts).toEqual({ hits: 4, black: 2, purple: 1, multi: 0, sf: 1, blue: 1 });
    await expectUserError(R.endRun(db, 't'), /No run/);
  });
});

describe('two runs open at once (Shield Stars 100 box + Splash 50 box)', () => {
  it('counts each break in the run it is from, TikTok orders included; boxes, singles and ending are per run', async () => {
    const R = await import('../src/runlog.js');
    await useListing();
    const shield = await R.startRun(db, 't', { boxes: 100, name: 'Shield Stars' });
    // A second run needs a name, and the same name twice is refused (a double tap).
    await expectUserError(R.startRun(db, 't', { boxes: 50 }), /Give this run a name/);
    const splash = await R.startRun(db, 't', { boxes: 50, name: 'Splash' });
    await expectUserError(R.startRun(db, 't', { boxes: 50, name: ' splash ' }), /already open/);
    // The app must still start (migrations run at every start) while two runs are open.
    const { migrate } = await import('../src/db.js');
    await migrate(db);
    // Both tabs stay on the run that was open first.
    let br = await R.breakRuns(db);
    expect(br.open.map((r) => r.name)).toEqual(['Shield Stars', 'Splash']);
    expect(br.teams).toEqual({ id: shield.id, name: 'Shield Stars' });
    expect(br.divisions).toEqual({ id: shield.id, name: 'Shield Stars' });

    // Shield Stars box break: one team by hand, one from a TikTok order.
    const kc = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', kc.id, 'Patrick Mahomes **BLK');
    fake.createOrder({ skuId: teamSku('BUF'), buyer: 'Mossy' });
    await poller.tick(); await poller.tick();
    const buf = (await db.query(`select id, run_id from team_sales where team = 'BUF'`)).rows[0];
    expect(buf.run_id).toBe(shield.id);
    await B.setHits(db, 't', buf.id, 'Josh Allen Custom');

    // Next break is a Splash box: pick Splash on the Teams tab, then sell.
    await B.newBoxBreak(db, 't');
    await R.setBreakRun(db, 't', { kind: 'teams', runId: splash.id });
    fake.createOrder({ skuId: teamSku('PHI'), buyer: 'Late' });
    await poller.tick(); await poller.tick();
    const phi = (await db.query(`select id, run_id from team_sales where team = 'PHI' and status = 'active'`)).rows[0];
    expect(phi.run_id).toBe(splash.id);
    await B.setHits(db, 't', phi.id, 'Jalen Hurts SF');
    // A divisional sold meanwhile counts for the run its tab is on (Shield Stars).
    const dv = await B.assignTeam(db, 't', { kind: 'divisions', team: 'AFC West', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', dv.id, 'Broncos John Elway #c');

    // Boxes and singles need the run when two are open.
    await expectUserError(R.setBoxesOpened(db, 't', { delta: 1 }), /Pick the run/);
    await R.setBoxesOpened(db, 't', { delta: 1, runId: splash.id });
    await R.addSingle(db, 't', { hit: 'Emmitt Smith Dome', runId: shield.id });
    let s = await R.getRunState(db);
    const view = (id: number) => s.open.find((r: any) => r.id === id)!;
    expect(view(shield.id)).toMatchObject({ opened: 4, counts: { hits: 4, black: 1, purple: 1, blue: 1 } });
    expect(view(shield.id).teamCounts.find((t: any) => t.abbr === 'DEN')!.count).toBe(1);
    expect(view(splash.id)).toMatchObject({ opened: 2, counts: { hits: 1, sf: 1 } }); // 1 hit + 1 by hand

    // Picked the wrong run for the last break: move it, and every spot in it moves.
    await R.setBreakRun(db, 't', { kind: 'teams', runId: splash.id, which: 'last' });
    br = await R.breakRuns(db);
    expect(br.lastTeams).toEqual({ id: splash.id, name: 'Splash' });
    s = await R.getRunState(db);
    expect(view(shield.id).counts.hits).toBe(2);
    expect(view(splash.id).counts.hits).toBe(3);

    // Ending Splash keeps Shield Stars open; the Teams tab moves to the run still open.
    await expectUserError(R.endRun(db, 't'), /Pick the run/);
    await R.endRun(db, 't', splash.id);
    br = await R.breakRuns(db);
    expect(br.open.map((r) => r.name)).toEqual(['Shield Stars']);
    expect(br.teams?.id).toBe(shield.id);
    await expectUserError(R.setBreakRun(db, 't', { kind: 'teams', runId: splash.id }), /has ended/);
    s = await R.getRunState(db);
    expect(s.past[0]).toMatchObject({ name: 'Splash', opened: 4, counts: { hits: 3 } });
    // With one run open, nothing needs picking again.
    await R.addSingle(db, 't', { hit: 'Barry Sanders' });
    await R.renameRun(db, 't', shield.id, 'Shield Stars Dec');
    expect((await R.getRunState(db)).active).toMatchObject({ name: 'Shield Stars Dec', counts: { hits: 3 } });
  });

  it('split break: one hit can count in the other run (tap a hit, pick its run)', async () => {
    const R = await import('../src/runlog.js');
    const { parseHits, serializeHits } = await import('../src/hits.js');
    const shield = await R.startRun(db, 't', { boxes: 100, name: 'Shield Stars' });
    const splash = await R.startRun(db, 't', { boxes: 50, name: 'Splash' });
    // The tag round-trips with the team and color tags, in any order.
    expect(parseHits(`John Elway @DEN ~R${splash.id} #c`)[0]).toMatchObject({ text: 'John Elway', team: 'DEN', run: splash.id, chaser: true });
    expect(parseHits(`John Elway #p ~r${splash.id}`)[0]).toMatchObject({ text: 'John Elway', run: splash.id, paint: true });
    expect(serializeHits(parseHits(`John Elway ~R${splash.id} @DEN #c`))).toBe(`John Elway @DEN ~R${splash.id} #c`);

    // Shield Stars break; Josh Allen came out of the Splash box ripped in the same break.
    const buf = await B.assignTeam(db, 't', { team: 'BUF', buyer: 'Mossy', how: 'bought', price: 1 });
    await B.setHits(db, 't', buf.id, `Jim Kelly **BLK, Josh Allen Custom ~R${splash.id}`);
    let s = await R.getRunState(db);
    const view = (id: number) => s.open.find((r: any) => r.id === id)!;
    expect(view(shield.id).counts).toMatchObject({ hits: 1, black: 1, purple: 0 });
    expect(view(splash.id).counts).toMatchObject({ hits: 1, black: 0, purple: 1 });
    expect(view(splash.id).teamCounts.find((t: any) => t.abbr === 'BUF')!.count).toBe(1);
    expect(view(splash.id).hitList[0]).toMatchObject({ text: 'Josh Allen Custom', baseRun: shield.id, team: 'BUF' });
    // A single logged in Splash can be moved to Shield Stars the same way.
    await R.addSingle(db, 't', { hit: `Emmitt Smith Dome ~R${shield.id}`, runId: splash.id });
    s = await R.getRunState(db);
    expect(view(shield.id).counts.hits).toBe(2);
    expect(view(splash.id).counts.hits).toBe(1);
    // Moving the whole break keeps the hit that was picked for Splash in Splash.
    await R.setBreakRun(db, 't', { kind: 'teams', runId: splash.id });
    s = await R.getRunState(db);
    expect(view(splash.id).counts.hits).toBe(2);
    expect(view(shield.id).counts.hits).toBe(1);
  });

  it('a long hit list keeps its run tags (no silent cut)', async () => {
    const R = await import('../src/runlog.js');
    await R.startRun(db, 't', { boxes: 100, name: 'Shield Stars' });
    const splash = await R.startRun(db, 't', { boxes: 50, name: 'Splash' });
    const kc = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', price: 1 });
    const hits = Array.from({ length: 14 }, (_, i) => `Patrick Mahomes Chrome Custom SF ${i} ~R${splash.id} #pc`).join(', ');
    expect(hits.length).toBeGreaterThan(400);
    await B.setHits(db, 't', kc.id, hits);
    const s = await R.getRunState(db);
    expect(s.open.find((r: any) => r.id === splash.id)!.counts.hits).toBe(14);
    await expectUserError(B.setHits(db, 't', kc.id, 'x'.repeat(2001)), /too many hits/);
  });

  it('a 12 box run next to Shield Stars and Splash: own hits, size can be fixed, and the app still starts', async () => {
    const R = await import('../src/runlog.js');
    const { migrate } = await import('../src/db.js');
    const shield = await R.startRun(db, 't', { boxes: 100, name: 'Shield Stars' });
    const splash = await R.startRun(db, 't', { boxes: 50, name: 'Splash' });
    const chosen = await R.startRun(db, 't', { boxes: 50, name: 'The Chosen 12' });
    await R.setBreakRun(db, 't', { kind: 'teams', runId: chosen.id });
    const kc = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', kc.id, `Patrick Mahomes **BLK, Travis Kelce ~R${splash.id}`);
    await R.setBoxesOpened(db, 't', { delta: 2, runId: chosen.id }); // plus Mahomes = 3
    await expectUserError(R.setRunBoxes(db, 't', chosen.id, 2), /already has 3 boxes opened/);
    await expectUserError(R.setRunBoxes(db, 't', chosen.id, 'x'), /how many boxes/);
    await R.setRunBoxes(db, 't', chosen.id, 12);
    await migrate(db); // startup with three runs open
    const s = await R.getRunState(db);
    const view = (id: number) => s.open.find((r: any) => r.id === id)!;
    expect(view(chosen.id)).toMatchObject({ boxes: 12, opened: 3 });
    expect([shield, splash, chosen].map((r) => view(r.id).counts.hits)).toEqual([0, 1, 1]);
    expect([view(shield.id).boxes, view(splash.id).boxes]).toEqual([100, 50]);
    await expectUserError(R.setBoxesOpened(db, 't', { value: 13, runId: chosen.id }), /between 0 and 12/);
  });

  it('on upgrade, spots already sold go to the run that was open when they sold', async () => {
    const R = await import('../src/runlog.js');
    const { migrate } = await import('../src/db.js');
    await R.startRun(db, 't', { boxes: 100, name: 'Old' });
    const a = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', a.id, 'Mahomes');
    // Pretend this database is from before v13: no run on spots, no run on the tabs.
    await db.query('drop trigger team_sales_default_run on team_sales');
    await db.query('alter table team_sales drop column run_id');
    await db.query('update board set teams_run_id = null, divisions_run_id = null');
    await migrate(db);
    expect((await db.query('select run_id from team_sales where id = $1', [a.id])).rows[0].run_id).toBeGreaterThan(0);
    expect((await R.breakRuns(db)).teams?.name).toBe('Old');
    expect((await R.getRunState(db)).active!.counts.hits).toBe(1);
    await migrate(db); // runs at every start: harmless
    expect((await R.getRunState(db)).active!.counts.hits).toBe(1);
  });
});

describe('boxes opened counts by itself from the hits logged', () => {
  it('each hit is one box, in the run it counts for; removing or moving a hit moves the count; +1/-1 corrects it', async () => {
    const R = await import('../src/runlog.js');
    const shield = await R.startRun(db, 't', { boxes: 100, name: 'Shield Stars' });
    const splash = await R.startRun(db, 't', { boxes: 4, name: 'Splash' });
    // The Run log, the run pickers on the tabs and the counter itself must agree.
    const opened = async (id: number) => {
      const a = (await R.getRunState(db)).open.find((r: any) => r.id === id)!.opened;
      expect((await R.breakRuns(db)).open.find((r) => r.id === id)!.opened).toBe(a);
      return a;
    };
    const kc = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', kc.id, 'Patrick Mahomes **BLK, Travis Kelce Custom SF'); // a hit with two colors is still one box
    expect(await opened(shield.id)).toBe(2);
    await B.setHits(db, 't', kc.id, 'Patrick Mahomes **BLK, Travis Kelce Custom SF'); // saved again: not counted twice
    expect(await opened(shield.id)).toBe(2);
    await R.addSingle(db, 't', { hit: 'Emmitt Smith Dome', runId: shield.id });
    expect(await opened(shield.id)).toBe(3);
    // Split break: Kelce came out of a Splash box.
    await B.setHits(db, 't', kc.id, `Patrick Mahomes **BLK, Travis Kelce Custom SF ~R${splash.id}`);
    expect([await opened(shield.id), await opened(splash.id)]).toEqual([2, 1]);
    // A box with no hit: +1 by hand stays on top of the hits logged later.
    await R.setBoxesOpened(db, 't', { delta: 1, runId: shield.id });
    await R.addSingle(db, 't', { hit: 'Barry Sanders', runId: shield.id });
    expect(await opened(shield.id)).toBe(4);
    const barry = (await R.getRunState(db)).open[0].singles.find((x: any) => x.hit === 'Barry Sanders')!;
    await R.updateSingle(db, 't', barry.id, { remove: true });
    expect(await opened(shield.id)).toBe(3);
    // "Match the hits" drops the correction.
    await R.setBoxesOpened(db, 't', { value: 2, runId: shield.id });
    await R.addSingle(db, 't', { hit: 'Jim Kelly', runId: shield.id });
    expect(await opened(shield.id)).toBe(3);
    // More hits than boxes: every hit is still logged, the count stops at the size, and -1 works from there.
    for (let i = 0; i < 5; i++) await R.addSingle(db, 't', { hit: `Hit ${i}`, runId: splash.id });
    expect(await opened(splash.id)).toBe(4);
    await R.setBoxesOpened(db, 't', { delta: -1, runId: splash.id });
    expect(await opened(splash.id)).toBe(3);
  });

  it('on upgrade, every run keeps the count it showed, and new hits add to it', async () => {
    const R = await import('../src/runlog.js');
    const { migrate } = await import('../src/db.js');
    const shield = await R.startRun(db, 't', { boxes: 100, name: 'Shield Stars' });
    const splash = await R.startRun(db, 't', { boxes: 50, name: 'Splash' });
    const kc = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', kc.id, `Mahomes @KC #p, Kelce ~R${splash.id} #c, Rice @KC ~R${splash.id}, `);
    await R.addSingle(db, 't', { hit: 'Emmitt Smith Dome', runId: splash.id });
    // Pretend this database is from before v15: counted by hand only.
    await db.query('alter table runs drop column boxes_adjust');
    await db.query('update runs set boxes_opened = 40 where id = $1', [shield.id]);
    await db.query('update runs set boxes_opened = 1 where id = $1', [splash.id]);
    await migrate(db);
    const opened = async () => (await R.getRunState(db)).open.map((r: any) => r.opened);
    expect(await opened()).toEqual([40, 1]);
    await migrate(db); // runs at every start: harmless
    await R.addSingle(db, 't', { hit: 'Jim Kelly', runId: shield.id });
    await R.addSingle(db, 't', { hit: 'Josh Allen', runId: splash.id });
    expect(await opened()).toEqual([41, 2]);
  });
});

describe('run log: paste from the spreadsheet', () => {
  // Same shape as Bailey's sheet (names made up: this repository is public).
  const PASTE = [
    'ALPHA\tCOWBOYS\tCEEDEE LAMB FANATICS 1/1', '\t49ERS\tCMC', 'BRAVO\tRAIDERS\tASHTON JEANTY SCRIPT **BLK',
    '\tRAMS\tDEVONTE ADAMS CUSTOM SF', 'CHARLIE\tCHARGERS\tHERBERT/ HAMPTON DUAL', '',
    '\tPATRIOTS\tJULIAN EDELMAN **BLK\tMAYE/  HENDERSON', '\tSAINTS\tCHRIS OLAVE **BLK\tDREW BREES CHROME SF\t',
    'BRAVO\tBEARS\tBRIAN URLACHER CUSTOM SF\tDIVISIONAL\tNN', 'DELTA\tSTEELERS\tJACK LAMBERT  **BLK\tDIVISIONAL\tAN',
  ].join('\r\n');

  it('reads owners, teams, several hits per row and divisional rows; can be undone', async () => {
    const R = await import('../src/runlog.js');
    const rows = R.parseRunPaste(PASTE);
    expect(rows).toHaveLength(11);
    expect(rows[1]).toEqual({ buyer: 'ALPHA', team: '49ERS', hit: 'CMC', source: 'team' });
    expect(rows[5].buyer).toBeNull(); // blank line resets the owner
    expect(rows[6]).toMatchObject({ team: 'PATRIOTS', hit: 'MAYE/ HENDERSON' });
    expect(rows[9]).toEqual({ buyer: 'BRAVO', team: 'BEARS (NN)', hit: 'BRIAN URLACHER CUSTOM SF', source: 'divisional' });
    await expectUserError(R.importRunPaste(db, 't', PASTE), /Start a run/);
    await R.startRun(db, 't', { boxes: 100 });
    const r = await R.importRunPaste(db, 't', PASTE);
    expect(r.imported).toBe(11);
    expect((await R.getRunState(db)).active!.counts).toEqual({ hits: 11, black: 4, purple: 3, multi: 2, sf: 3, blue: 0 });
    // Rows that came in with no owner can be filled in afterwards; the old value goes to the audit log.
    const blank = (await db.query(`select id from run_singles where buyer is null and hit = 'JULIAN EDELMAN **BLK'`)).rows[0];
    await R.updateSingle(db, 't', blank.id, { buyer: '  Fake Owner ' });
    expect((await db.query('select buyer, hit from run_singles where id = $1', [blank.id])).rows[0]).toEqual({ buyer: 'Fake Owner', hit: 'JULIAN EDELMAN **BLK' });
    expect((await db.query(`select count(*)::int n from audit_log where action = 'run_single_owner'`)).rows[0].n).toBe(1);
    await R.undoImport(db, 't', r.batch);
    expect((await R.getRunState(db)).active!.counts.hits).toBe(0);
  });
});

describe('one hit with two colored papers', () => {
  it('lets purple, red and blue be on together and counts each', async () => {
    const { parseHits, serializeHits, toggleColor, tally, colorClass } = await import('../src/hits.js');
    // Drew Brees custom SF came with blue and purple paper.
    let hits = parseHits('Drew Brees Custom SF, Joe Montana');
    expect(hits[0]).toMatchObject({ paint: true, chaser: false, explicit: false });
    hits = toggleColor(hits, 0, 'chaser');
    expect(serializeHits(hits)).toBe('Drew Brees Custom SF #pc, Joe Montana');
    expect(tally(parseHits(serializeHits(hits)))).toEqual({ hits: 2, black: 0, purple: 1, multi: 0, sf: 1, blue: 1 });
    expect(colorClass(hits[0])).toBe('c-paint c-chaser');
    // a red/multi custom, guessed from the text and typed as a tag
    expect(parseHits('Herbert/Hampton dual custom')[0]).toMatchObject({ paint: true, multi: true });
    expect(parseHits('Rice/Young paint #mp @SF')[0]).toMatchObject({ text: 'Rice/Young paint', team: 'SF', paint: true, multi: true, chaser: false });
    expect(tally(parseHits('A #pmc, B #n, C #m'))).toMatchObject({ purple: 1, multi: 2, blue: 1 });
    // turning every color off saves as plain, so the guess does not come back
    let one = toggleColor(parseHits('Kurt Warner Custom'), 0, 'paint');
    expect(serializeHits(one)).toBe('Kurt Warner Custom #n');
    expect(parseHits(serializeHits(one))[0]).toMatchObject({ paint: false, multi: false, chaser: false, explicit: true });
    one = toggleColor(one, 0, 'multi');
    expect(serializeHits(one)).toBe('Kurt Warner Custom #m');
  });
});

describe('helmets per team in a run', () => {
  it('counts each hit for its team: team board, divisional (named or picked), pasted rows and singles', async () => {
    const R = await import('../src/runlog.js');
    const { parseHits, serializeHits } = await import('../src/hits.js');
    expect(parseHits('John Elway @den #p')[0]).toMatchObject({ text: 'John Elway', team: 'DEN', paint: true, explicit: true });
    expect(parseHits('John Elway #c @DEN')[0]).toMatchObject({ text: 'John Elway', team: 'DEN', chaser: true, paint: false });
    expect(serializeHits(parseHits('John Elway #c @DEN'))).toBe('John Elway @DEN #c');

    await R.startRun(db, 't', { boxes: 100 });
    const kc = await B.assignTeam(db, 't', { team: 'KC', buyer: 'A', how: 'bought', price: 1 });
    await B.setHits(db, 't', kc.id, 'Patrick Mahomes, Travis Kelce **BLK');
    const aw = await B.assignTeam(db, 't', { kind: 'divisions', team: 'AFC West', buyer: 'Rob', how: 'bought', price: 1 });
    await B.setHits(db, 't', aw.id, 'Broncos John Elway, Phillip Rivers **BLK, Cowboys Emmitt'); // Cowboys is not in AFC West: needs a pick
    await R.importRunPaste(db, 't', 'X\tCHIEFS\tDERRICK THOMAS\nY\tBEARS\tURLACHER\tDIVISIONAL\tNN');
    await R.addSingle(db, 't', { hit: 'Dome Emmitt Smith' });

    let a = (await R.getRunState(db)).active!;
    const c = (abbr: string) => a.teamCounts.find((t: any) => t.abbr === abbr)!.count;
    expect(c('KC')).toBe(3);
    expect(c('DEN')).toBe(1);
    expect(c('CHI')).toBe(1);
    expect(a.unassigned.map((u: any) => u.text)).toEqual(['Phillip Rivers **BLK', 'Cowboys Emmitt', 'Dome Emmitt Smith']);
    expect(a.unassigned[0].options).toEqual(['DEN', 'KC', 'LV', 'LAC']);

    // Pick the team for the divisional hit and for the dome.
    const u0 = a.unassigned[0];
    const hits = parseHits(u0.raw); hits[u0.index].team = 'LAC';
    await B.setHits(db, 't', u0.id, serializeHits(hits));
    const u2 = a.unassigned[2];
    await R.updateSingle(db, 't', u2.id, { hit: 'Dome Emmitt Smith @DAL' });
    a = (await R.getRunState(db)).active!;
    expect(c('LAC')).toBe(1);
    expect(c('DAL')).toBe(1);
    expect(a.unassigned).toHaveLength(1);
    expect(a.counts.hits).toBe(8);
  });

  it('breaker screen gets the remaining teams once the team board is in use', async () => {
    expect((await E.getDisplayState(db)).teamsLeft).toBeNull();
    await B.assignTeam(db, 't', { team: 'KC', buyer: 'A', how: 'bought', price: 1 });
    await B.assignTeam(db, 't', { kind: 'divisions', team: 'NFC North', buyer: 'A', how: 'bought', price: 1 });
    const left = (await E.getDisplayState(db)).teamsLeft!;
    expect(left).toHaveLength(31);
    expect(left).not.toContain('Chiefs');
    expect(left).toContain('Bears'); // divisional spots don't take teams off this bar
  });
});

describe('giveaway wheel shuffles entries (Bailey, 7 Dec)', () => {
  it('one slice per entry, every entry kept, a person\'s entries spread out', async () => {
    const { shuffleEntries } = await import('../src/wheel.js');
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const pool = [{ name: 'Rob', entries: 20 }, { name: 'Kadie', entries: 10 }, { name: 'Mossy', entries: 3 }, { name: 'Orod', entries: 1 }];
    const out = shuffleEntries(pool, rnd);
    expect(out).toHaveLength(34);
    for (const p of pool) expect(out.filter((n) => n === p.name)).toHaveLength(p.entries);
    // Rob's 20 are not one block: they're spread over most of the wheel
    const robs = out.map((n, i) => (n === 'Rob' ? i : -1)).filter((i) => i >= 0);
    expect(robs[robs.length - 1] - robs[0]).toBeGreaterThan(25);
    const sameNeighbours = out.filter((n, i) => i > 0 && out[i - 1] === n).length;
    expect(sameNeighbours).toBeLessThan(15); // 20 of 34 are Rob, so some touching is unavoidable
    let run = 1, longest = 1;
    for (let i = 1; i < out.length; i++) { run = out[i] === out[i - 1] ? run + 1 : 1; longest = Math.max(longest, run); }
    expect(longest).toBeLessThanOrEqual(5);
  });
});

describe('Main winners take credit or an open team (Bailey, 11 Dec)', () => {
  it('a Main card can pick an open team instead of credit; finishing Main gives it out, paid with that credit', async () => {
    await E.openRound(db, 't', 'L1', '3');
    const L1 = (await rounds(db, 'L1')).current!;
    await fillRound(db, L1.id, 'm');
    // No team break tonight: credit only, no team list.
    expect((await E.getState(db)).openTeams).toBeNull();
    await useListing();
    fake.createOrder({ skuId: teamSku('KC'), buyer: 'Zed' });
    await poller.tick();
    const open = (await E.getState(db)).openTeams!;
    expect(open.length).toBe(31);
    expect(open.find((t) => t.abbr === 'KC')).toBeUndefined();
    expect(open.find((t) => t.abbr === 'BUF')!.price).toBe(110);

    // Card 1 (m0): $100 credit, takes the Bills ($110) -> owes $10. Card 2 (m1): $100, takes the Jets ($40) -> $60 left.
    // Card 3 (m2): keeps $100 credit.
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 1, division: 0, credit: 100, team: 'BUF' });
    await expectUserError(E.setCard(db, 't', { roundId: L1.id, cardNo: 2, division: 1, credit: 100, team: 'KC' }), /already taken/);
    await expectUserError(E.setCard(db, 't', { roundId: L1.id, cardNo: 2, division: 1, credit: 100, team: 'BUF' }), /Card 1 already picked/);
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 2, division: 1, credit: 100, team: 'nyj' });
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 3, division: 2, credit: 100 });
    // Changing the division or credit without a team keeps the pick (the credit box does not send one).
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 1, division: 0, credit: 100 });
    let cards = (await rounds(db, 'L1')).current!.cards;
    expect(cards.map((c) => c.team)).toEqual(['BUF', 'NYJ', null]);
    // Back to credit and then the team again.
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 2, division: 1, credit: 100, team: '' });
    expect((await rounds(db, 'L1')).current!.cards[1].team).toBeNull();
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 2, division: 1, credit: 100, team: 'NYJ' });

    const { summary } = await E.completeRound(db, 't', L1.id);
    expect(summary).toEqual(['m0 won card 1: takes the Bills (owes $10.00)', 'm1 won card 2: takes the Jets ($60.00 credit left)', 'm2 won card 3 ($100.00 credit)']);
    expect(await balance('m0')).toBe(0);
    expect(await balance('m1')).toBe(60);
    expect(await balance('m2')).toBe(100);
    const bills = (await team('BUF')).sale!;
    expect(bills).toMatchObject({ buyer: 'm0', kind: 'suppy', price: 110, creditUsed: 100, due: 10 });
    expect((await team('NYJ')).sale).toMatchObject({ buyer: 'm1', kind: 'suppy', price: 40, creditUsed: 40, due: 0 });
    // Teams won on Main earn no giveaway entries beyond the L1 spot.
    expect(await entriesOf('m1')).toBe(10);
    // Clearing the team gives the credit back.
    await B.removeTeam(db, 't', bills.id);
    expect(await balance('m0')).toBe(100);
  });

  it('if the picked team sells on TikTok before Main is finished, finishing stops and says which card to change', async () => {
    await useListing();
    await E.openRound(db, 't', 'L1', '1');
    const L1 = (await rounds(db, 'L1')).current!;
    await fillRound(db, L1.id, 'm');
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 1, division: 3, credit: 80, team: 'GB' });
    fake.createOrder({ skuId: teamSku('GB'), buyer: 'Zed' });
    await poller.tick();
    await expectUserError(E.completeRound(db, 't', L1.id), /Card 1 \(m3\): The Green Bay Packers already belong to Zed\. Pick another team or "Credit"/);
    expect(await balance('m3')).toBe(0); // nothing half-done
    await E.setCard(db, 't', { roundId: L1.id, cardNo: 1, division: 3, credit: 80, team: null });
    expect((await E.completeRound(db, 't', L1.id)).summary).toEqual(['m3 won card 1 ($80.00 credit)']);
    expect(await balance('m3')).toBe(80);
  });

  it('feeder cards ignore a team', async () => {
    await useListing();
    await E.openRound(db, 't', 'L2', '1-1-0');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.setCard(db, 't', { roundId: L2.id, cardNo: 1, division: 0, team: 'BUF' });
    expect((await rounds(db, 'L2')).current!.cards[0].team).toBeNull();
  });
});
