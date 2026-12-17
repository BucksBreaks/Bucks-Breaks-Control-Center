import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import * as B from '../src/boxbreak.js';
import * as S from '../src/sales.js';
import { LISTINGS } from '../src/catalog.js';
import { FakeTikTokShop, FAKE_CREDENTIALS, FAKE_TEAM_PRODUCT } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { freshDb, D, rounds } from './helpers.js';

let db: Db, fake: FakeTikTokShop, server: FastifyInstance, client: TikTokClient;

beforeEach(async () => {
  db = await freshDb();
  fake = new FakeTikTokShop();
  server = Fastify();
  fake.register(server);
  await server.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(server.server.address() as any).port}/fake-tiktok`;
  client = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: base, authBase: base, seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
  await E.setTikTokMode(db, 't', 'rehearsal');
});
afterEach(async () => { await server.close(); await db.end(); });

const pid = (level: string, format: string) => LISTINGS.find((l) => l.level === level && l.format === format)!.productId;
const savePrices = async () => {
  const r = await S.readSuppyPrices(client);
  expect(r.problems).toEqual([]);
  await S.setSuppyPrices(db, 't', r.prices);
};
const balance = async (name: string) => Number((await db.query(`select coalesce(sum(amount),0) b from credit_entries where buyer_key = $1`, [name.toLowerCase()])).rows[0].b);
const setTime = (table: string, id: number, iso: string) => db.query(`update ${table} set created_at = $2 where id = $1`, [id, iso]);

describe('suppy spot prices', () => {
  it('reads the five listing prices from TikTok without changing anything, and saves them', async () => {
    const before = fake.writes.length;
    await savePrices();
    expect(fake.writes.length).toBe(before);
    const s = await E.getState(db);
    expect(s.suppyPrices.find((p) => p.productId === pid('L3', '1-1-1'))!.price).toBe(10);
    expect(s.suppyPrices.find((p) => p.productId === pid('L1', 'MAIN'))!.price).toBe(60);
  });

  it('works out a round\'s price from its level and format', () => {
    const prices = { [pid('L3', '1-1-0')]: 8, [pid('L3', '1-1-1')]: 10, [pid('L2', '1-1-0')]: 20, [pid('L2', '1-1-1')]: 20, [pid('L1', 'MAIN')]: 60 };
    expect(S.spotPrice(prices, 'L3', '1-1-1')).toBe(10);
    expect(S.spotPrice(prices, 'L3', '1-0-0')).toBe(null); // no listing and L3 prices differ: type it
    expect(S.spotPrice(prices, 'L2', '2-1-0')).toBe(20); // both L2 listings cost the same
    expect(S.spotPrice(prices, 'L1', '3')).toBe(60); // Main, any number of winners
    expect(S.spotPrice({}, 'L3', '1-1-1')).toBe(null);
  });

  it('off-platform and credit spots get the listing price; a typed amount wins; changing payment re-prices', async () => {
    await savePrices();
    await E.openRound(db, 't', 'L3', '1-1-1');
    const { current } = await rounds(db, 'L3');
    expect((current as any).price).toBe(10);
    await E.adjustCredit(db, 't', { buyer: 'Cred', amount: 50, direction: 'add', reason: 'main_win' });
    const a = await E.addManualClaim(db, 't', { roundId: current!.id, division: D('AFC East'), buyer: 'Venmo Val', payment: 'offplatform' });
    await E.addManualClaim(db, 't', { roundId: current!.id, division: D('AFC North'), buyer: 'Cred', payment: 'credit' });
    await E.addManualClaim(db, 't', { roundId: current!.id, division: D('AFC South'), buyer: 'Deal', payment: 'offplatform', amount: 7 });
    const m = await E.addManualClaim(db, 't', { roundId: current!.id, division: D('AFC West'), buyer: 'Plain', payment: 'other' });
    const amt = async (id: number) => (await db.query('select amount from claims where id = $1', [id])).rows[0].amount;
    expect(Number(await amt(a.claimId))).toBe(10);
    expect(await balance('Cred')).toBe(40);
    expect(await amt(m.claimId)).toBe(null);
    await E.setPayment(db, 't', m.claimId, 'offplatform', null);
    expect(Number(await amt(m.claimId))).toBe(10);
  });
});

describe('off-platform sales log', () => {
  it('lists only off-platform sales, grouped by night (6 AM to 6 AM Central), with totals and a spreadsheet', async () => {
    await savePrices();
    await E.openRound(db, 't', 'L2', '1-1-1');
    const { current } = await rounds(db, 'L2');
    const tonight1 = await E.addManualClaim(db, 't', { roundId: current!.id, division: D('NFC East'), buyer: 'Early Ed', payment: 'offplatform' });
    const tonight2 = await E.addManualClaim(db, 't', { roundId: current!.id, division: D('NFC West'), buyer: '=Late Lu', payment: 'offplatform' });
    const lastNight = await E.addManualClaim(db, 't', { roundId: current!.id, division: D('NFC North'), buyer: 'Yesterday Yo', payment: 'offplatform', amount: 22 });
    const gone = await E.addManualClaim(db, 't', { roundId: current!.id, division: D('NFC South'), buyer: 'Refunded Ray', payment: 'offplatform' });
    await E.addManualClaim(db, 't', { roundId: current!.id, division: D('AFC East'), buyer: 'Manual Mo', payment: 'other' });
    await E.adjustCredit(db, 't', { buyer: 'Cred', amount: 50, direction: 'add', reason: 'main_win' });
    await E.addManualClaim(db, 't', { roundId: current!.id, division: D('AFC West'), buyer: 'Cred', payment: 'credit' });
    await E.removeClaim(db, 't', gone.claimId, 'refunded');
    // Box break team bought off-platform at the listing price.
    await B.setTeamListing(db, 't', await B.readTeamListing(client, FAKE_TEAM_PRODUCT, 'rehearsal'));
    const team = await B.assignTeam(db, 't', { team: 'CHI', buyer: 'Bear Fan', how: 'bought', payment: 'offplatform' });

    // Dec 9 stream: 8 PM and 12:30 AM Central are one night; 5 PM on Dec 8 is the night before.
    await setTime('claims', tonight1.claimId, '2026-12-10T02:00:00Z');
    await setTime('claims', tonight2.claimId, '2026-12-10T06:30:00Z');
    await setTime('team_sales', team.id, '2026-12-10T03:00:00Z');
    await setTime('claims', lastNight.claimId, '2026-12-08T23:00:00Z');

    const log = await S.salesLog(db);
    expect(log.nights.map((n) => [n.night, n.count, n.total])).toEqual([['2026-12-09', 3, 50 + (team.price ?? 0)], ['2026-12-08', 1, 22]]);
    expect(log.night).toBe('2026-12-09');
    expect(log.sales.map((s) => s.buyer)).toEqual(['Early Ed', 'Bear Fan', '=Late Lu']);
    expect(log.sales[0].what).toBe('L2 spot: NFC East (round 1)');
    expect(log.sales[1].what).toBe('Team: Chicago Bears');

    const old = await S.salesLog(db, '2026-12-08');
    expect(old.sales.map((s) => [s.buyer, s.amount])).toEqual([['Yesterday Yo', 22]]);

    const f = await S.salesCsv(db, '2026-12-09');
    expect(f.name).toBe('off-platform-2026-12-09.csv');
    expect(f.body).toContain("'=Late Lu"); // never runs as a formula
    expect(f.body.trim().split('\n').at(-1)).toContain(`Total,${50 + (team.price ?? 0)}`);
  });

  it('shows older sales with no price, and leaves them out of the total', async () => {
    await E.openRound(db, 't', 'L3', '1-1-0');
    const { current } = await rounds(db, 'L3');
    await E.addManualClaim(db, 't', { roundId: current!.id, division: D('AFC East'), buyer: 'Old One', payment: 'offplatform' });
    const log = await S.salesLog(db);
    expect(log.missing).toBe(1);
    expect(log.total).toBe(0);
    expect(log.sales[0].amount).toBe(null);
  });

  it('logs domes and other items typed in, with quantity, note and an earlier night, and can remove them', async () => {
    expect((await S.salesLog(db)).items).toEqual(['Dome']);
    const tonight = S.nightOf(new Date());
    const dome = await S.addOtherSale(db, 't', { item: '  Dome ', buyer: 'Dome Dan', qty: 2, price: 12.5, note: 'Venmo' });
    expect(dome.night).toBe(tonight);
    await S.addOtherSale(db, 't', { item: 'Toploaders', price: '5' });
    const old = await S.addOtherSale(db, 't', { item: 'Dome', buyer: '+Old Ollie', price: 10, night: '2026-12-01' });
    expect(old.night).toBe('2026-12-01');

    let log = await S.salesLog(db);
    expect(log.night).toBe(tonight);
    expect(log.total).toBe(30);
    expect(log.sales.map((s) => [s.what, s.buyer, s.amount, s.note])).toEqual([['2 × Dome', 'Dome Dan', 25, 'Venmo'], ['Toploaders', '', 5, undefined]]);
    expect(log.items).toEqual(['Dome', 'Toploaders']);
    expect(log.nights.map((n) => [n.night, n.count, n.total])).toEqual([[tonight, 2, 30], ['2026-12-01', 1, 10]]);
    const f = await S.salesCsv(db, '2026-12-01');
    expect(f.body).toContain("'+Old Ollie,Dome,10");

    await S.removeOtherSale(db, 't', log.sales[0].otherId!);
    await expect(S.removeOtherSale(db, 't', log.sales[0].otherId!)).rejects.toThrow('already gone');
    log = await S.salesLog(db);
    expect(log.sales.map((s) => s.what)).toEqual(['Toploaders']);
    expect(log.total).toBe(5);
  });

  it('turns away a sale with no item, a bad price or quantity, or a night that has not happened', async () => {
    await expect(S.addOtherSale(db, 't', { item: ' ', price: 5 })).rejects.toThrow('Type what was sold');
    await expect(S.addOtherSale(db, 't', { item: 'Dome' })).rejects.toThrow('price');
    await expect(S.addOtherSale(db, 't', { item: 'Dome', price: -1 })).rejects.toThrow('price');
    await expect(S.addOtherSale(db, 't', { item: 'Dome', price: 5, qty: 1.5 })).rejects.toThrow('Quantity');
    await expect(S.addOtherSale(db, 't', { item: 'Dome', price: 5, night: '2999-01-01' })).rejects.toThrow('not happened');
    expect((await S.salesLog(db)).sales).toEqual([]);
  });

  it('works out the night: before 6 AM Central counts as the night before', () => {
    expect(S.nightOf(new Date('2026-12-10T06:30:00Z'))).toBe('2026-12-09'); // 12:30 AM Central
    expect(S.nightOf(new Date('2026-12-10T12:30:00Z'))).toBe('2026-12-10'); // 6:30 AM Central
    expect(S.nightOf(new Date('2026-07-01T10:59:00Z'))).toBe('2026-06-30'); // 5:59 AM CDT
  });
});
