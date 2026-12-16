import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { OrderPoller } from '../src/tiktok/poller.js';
import { StockPuller } from '../src/tiktok/puller.js';
import { skusFor } from '../src/catalog.js';
import { freshDb, D, rounds } from './helpers.js';

// 16 Dec 2026, live stream: L3 orders stopped coming in mid-stream. "Last successful check" froze
// with no error: the order reader had stopped without saying so. These tests make sure it can't.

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
  await E.openRound(db, 't', 'L3', '1-1-1');
});
afterEach(async () => { await server.close(); await db.end(); });

const l3 = async (div: string) => (await rounds(db, 'L3')).current!.spots[D(div)].claim;
const buy = (div: string, buyer: string) => fake.createOrder({ skuId: fake.skuFor('L3', '1-1-1', div), buyer });

describe('order reader never stops silently', () => {
  it('a database connection left holding the old reader lock no longer blocks orders', async () => {
    const zombie = await db.connect(); // the old reader's lock, held by a connection that never let go
    await zombie.query('select pg_advisory_lock(7002), pg_advisory_lock(7003)');
    try {
      buy('AFC East', 'FirstBuyer');
      const poller = new OrderPoller(db, { live: null, rehearsal: client }, 50);
      await poller.tick();
      expect((await l3('AFC East'))?.buyer).toBe('FirstBuyer');
    } finally { zombie.release(true); }
  });

  it('a lease left by a crashed process runs out; a live one from another copy is respected', async () => {
    await db.query(`insert into leases (name, owner, until) values ('order_poller', 'other-copy', now() + interval '1 hour')`);
    buy('AFC North', 'Waiting');
    const poller = new OrderPoller(db, { live: null, rehearsal: client }, 50);
    await poller.tick();
    expect(await l3('AFC North')).toBeFalsy(); // the other copy is reading; no double work
    await db.query(`update leases set until = now() - interval '1 second' where name = 'order_poller'`); // it crashed
    await poller.tick();
    expect((await l3('AFC North'))?.buyer).toBe('Waiting');
  });

  it('a stuck TikTok call is abandoned, shown as the last problem, and the next pass places the orders', async () => {
    let hang = true;
    const stuck = Object.create(client) as TikTokClient;
    stuck.searchOrdersUpdatedSince = (t: number, p?: string) => (hang ? new Promise(() => {}) : client.searchOrdersUpdatedSince(t, p));
    const poller = new OrderPoller(db, { live: null, rehearsal: stuck }, 50, 300);
    buy('NFC West', 'Third');
    const t0 = Date.now();
    await poller.guardedTick();
    expect(Date.now() - t0).toBeLessThan(2000);
    const b = (await db.query('select poll_last_error from board where id = 1')).rows[0];
    expect(b.poll_last_error).toMatch(/stuck and restarted/);
    expect(await l3('NFC West')).toBeFalsy();
    hang = false;
    await poller.guardedTick();
    expect((await l3('NFC West'))?.buyer).toBe('Third');
    const ok = (await db.query('select poll_last_error, poll_last_ok_at from board where id = 1')).rows[0];
    expect(ok.poll_last_error).toBeNull();
    expect(ok.poll_last_ok_at).not.toBeNull();
  });

  it('orders bought while the reader was down are all placed when it comes back', async () => {
    const poller = new OrderPoller(db, { live: null, rehearsal: client }, 50);
    buy('AFC East', 'Early');
    await poller.tick();
    // Reader down for a while; four more buyers check out, one of them already typed in by hand.
    const cur = (await rounds(db, 'L3')).current!;
    await E.addManualClaim(db, 't', { roundId: cur.id, division: D('NFC North'), buyer: 'TypedIn' });
    for (const [d, n] of [['AFC West', 'B1'], ['AFC South', 'B2'], ['NFC South', 'B3'], ['NFC North', 'TypedIn']]) buy(d, n);
    await poller.tick();
    for (const [d, n] of [['AFC East', 'Early'], ['AFC West', 'B1'], ['AFC South', 'B2'], ['NFC South', 'B3'], ['NFC North', 'TypedIn']]) expect((await l3(d))?.buyer).toBe(n);
    expect((await db.query(`select count(*)::int n from claims where status = 'active'`)).rows[0].n).toBe(5);
    expect((await l3('NFC North'))?.kind).toBe('tiktok'); // matched to the order, not doubled
  });

  it('stock pull also ignores a leftover lock', async () => {
    const zombie = await db.connect();
    await zombie.query('select pg_advisory_lock(7003)');
    try {
      await E.setAutoPull(db, 't', true);
      const cur = (await rounds(db, 'L3')).current!;
      await E.addManualClaim(db, 't', { roundId: cur.id, division: D('AFC West'), buyer: 'Cash' });
      await new StockPuller(db, { live: null, rehearsal: client }).tick();
      expect(skusFor('L3', D('AFC West')).map((s) => fake.stock.get(s.skuId))).toEqual([0, 0]);
    } finally { zombie.release(true); }
  });
});
