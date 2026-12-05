import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { OrderPoller } from '../src/tiktok/poller.js';
import { StockPuller } from '../src/tiktok/puller.js';
import { skusFor } from '../src/catalog.js';
import { freshDb, D, rounds, fillRound } from './helpers.js';

let db: Db, fake: FakeTikTokShop, server: FastifyInstance, puller: StockPuller, poller: OrderPoller;

beforeEach(async () => {
  db = await freshDb();
  fake = new FakeTikTokShop();
  server = Fastify();
  fake.register(server);
  await server.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(server.server.address() as any).port}/fake-tiktok`;
  const client = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: base, authBase: base, seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
  puller = new StockPuller(db, { live: null, rehearsal: client });
  poller = new OrderPoller(db, { live: null, rehearsal: client }, 50);
  await E.setTikTokMode(db, 't', 'rehearsal');
  await E.setAutoPull(db, 't', true);
});
afterEach(async () => { await server.close(); await db.end(); });

const stockOf = (level: string, div: string) => skusFor(level, D(div)).map((s) => fake.stock.get(s.skuId));
const allZeroWrites = () => fake.writes.every((w) => w.quantity === 0);

describe('automatic stock pull (only ever 0)', () => {
  it('manual buyer → both listings of that level/division go to 0, nothing else changes', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.addManualClaim(db, 't', { roundId: L2.id, division: D('NFC East'), buyer: 'Cash' });
    const t0 = Date.now();
    await puller.tick();
    const ms = Date.now() - t0;
    expect(stockOf('L2', 'NFC East')).toEqual([0, 0]);
    expect(stockOf('L2', 'NFC West')).toEqual([1, 1]);
    expect(stockOf('L3', 'NFC East')).toEqual([1, 1]);
    expect((await rounds(db, 'L2')).current!.spots[D('NFC East')].claim!.stockDone).toBe(true);
    expect(allZeroWrites()).toBe(true);
    expect(ms).toBeLessThan(1000);
  });

  it('off → no writes at all', async () => {
    await E.setAutoPull(db, 't', false);
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.addManualClaim(db, 't', { roundId: L2.id, division: 0, buyer: 'x' });
    await puller.tick();
    expect(fake.writes.length).toBe(0);
  });

  it('plucks are pulled; TikTok buyers and moved winners are not written', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D('AFC West') });
    fake.createOrder({ skuId: fake.skuFor('L3', '1-1-1', 'AFC East'), buyer: 'Tok' });
    await poller.tick();
    await puller.tick();
    expect(stockOf('L2', 'AFC West')).toEqual([0, 0]);
    expect(fake.writes.filter((w) => skusFor('L3', D('AFC East')).some((s) => s.skuId === w.skuId)).length).toBe(0);
  });

  it('8 rapid manual entries (the old failure pattern) → all 8 at 0, one call per product', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    await Promise.all(Array.from({ length: 8 }, (_, d) => E.addManualClaim(db, 't', { roundId: L3.id, division: d, buyer: 'r' + d })));
    const before = fake.calls;
    await puller.tick();
    expect(fake.calls - before).toBe(2); // L3 has 2 listings
    for (let d = 0; d < 8; d++) expect(skusFor('L3', d).every((s) => fake.stock.get(s.skuId) === 0)).toBe(true);
  });

  it('TikTok error → spot shows the problem, retries, then succeeds; order intake unaffected', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.addManualClaim(db, 't', { roundId: L2.id, division: 1, buyer: 'y' });
    fake.faults.failNext = 2; // both product calls fail
    await puller.tick();
    let c = (await rounds(db, 'L2')).current!.spots[1].claim!;
    expect(c.stockDone).toBe(false);
    expect(c.stockError).toMatch(/36009003/);
    fake.createOrder({ skuId: fake.skuFor('L2', '1-1-1', 'AFC East'), buyer: 'StillWorks' });
    await poller.tick();
    expect((await rounds(db, 'L2')).current!.spots[0].claim!.buyer).toBe('StillWorks');
    await db.query('update claims set stock_next_try = now()');
    await puller.tick();
    c = (await rounds(db, 'L2')).current!.spots[1].claim!;
    expect(c.stockDone).toBe(true);
    expect(c.stockError).toBeNull();
  });

  it('only the selling round is pulled: a manual entry in the current round while next is selling is left alone', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const cur = (await rounds(db, 'L3')).current!;
    await fillRound(db, cur.id, 'c', [5]);
    await puller.tick();
    const writesBefore = fake.writes.length;
    await E.openRound(db, 't', 'L3', '1-1-0');
    await E.addManualClaim(db, 't', { roundId: cur.id, division: 5, buyer: 'late' });
    await puller.tick();
    expect(fake.writes.length).toBe(writesBefore);
    const next = (await rounds(db, 'L3')).next!;
    await E.addManualClaim(db, 't', { roundId: next.id, division: 2, buyer: 'nx' });
    await puller.tick();
    expect(stockOf('L3', 'AFC South')).toEqual([0, 0]);
  });

  it('shop precedence: the moved manual buyer gets the new division pulled', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    await E.addManualClaim(db, 't', { roundId: L2.id, division: D('AFC East'), buyer: 'Manny' });
    await puller.tick();
    fake.createOrder({ skuId: fake.skuFor('L2', '1-1-0', 'AFC East'), buyer: 'Tok' });
    await poller.tick();
    await puller.tick();
    expect((await rounds(db, 'L2')).current!.spots[D('AFC North')].claim!.buyer).toBe('Manny');
    expect(stockOf('L2', 'AFC North')).toEqual([0, 0]);
    expect(allZeroWrites()).toBe(true);
  });
});
