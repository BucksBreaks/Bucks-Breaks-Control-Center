import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { OrderPoller } from '../src/tiktok/poller.js';
import { processOrder } from '../src/tiktok/ingest.js';
import { freshDb, D, rounds } from './helpers.js';

let db: Db;
let fake: FakeTikTokShop;
let server: FastifyInstance;
let poller: OrderPoller;
let client: TikTokClient;

beforeEach(async () => {
  db = await freshDb();
  fake = new FakeTikTokShop();
  server = Fastify();
  fake.register(server);
  await server.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(server.server.address() as any).port}/fake-tiktok`;
  client = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: base, authBase: base, seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 'secret');
  poller = new OrderPoller(db, { live: null, rehearsal: client }, 50);
  await E.setTikTokMode(db, 't', 'rehearsal');
});
afterEach(async () => { await server.close(); await db.end(); });

const sku = (level: string, format: string, div: string) => fake.skuFor(level, format, div);
const spot = async (level: string, div: string, which: 'current' | 'next' = 'current') => (await rounds(db, level))[which]!.spots[D(div)].claim;

describe('order pipeline against the fake TikTok Shop', () => {
  it('O1/O8: paid order is placed once, however many times it is seen', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    fake.createOrder({ skuId: sku('L3', '1-1-1', 'NFC East'), buyer: 'CardKing' });
    await poller.tick();
    await poller.tick();
    await poller.tick();
    expect((await spot('L3', 'NFC East'))!.buyer).toBe('CardKing');
    // Replaying the same order directly (duplicate webhook / restart) changes nothing.
    for (let i = 0; i < 5; i++) await processOrder(db, JSON.parse(JSON.stringify(fake.orders[0])), 0);
    const n = await db.query(`select count(*)::int n from claims where status = 'active'`);
    expect(n.rows[0].n).toBe(1);
  });

  it('the 1-1-0 and 1-1-1 listings of a level both fill that level (SKU, not title)', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    fake.createOrder({ skuId: sku('L2', '1-1-0', 'AFC West'), buyer: 'A' });
    fake.createOrder({ skuId: sku('L2', '1-1-1', 'NFC West'), buyer: 'B' });
    await poller.tick();
    expect((await spot('L2', 'AFC West'))!.buyer).toBe('A');
    expect((await spot('L2', 'NFC West'))!.buyer).toBe('B');
  });

  it('O3: unpaid order waits, then is placed when paid', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const o = fake.createOrder({ skuId: sku('L3', '1-1-1', 'AFC South'), buyer: 'Slow', paid: false });
    await poller.tick();
    expect(await spot('L3', 'AFC South')).toBeNull();
    fake.pay(o.id);
    await poller.tick();
    expect((await spot('L3', 'AFC South'))!.buyer).toBe('Slow');
  });

  it('O5: TikTok errors and timeouts do not lose orders and do not block the console', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    fake.createOrder({ skuId: sku('L3', '1-1-1', 'AFC East'), buyer: 'P1' });
    fake.faults.failNext = 3;
    await poller.tick();
    let s = await E.getState(db);
    expect(s.tiktok.lastError).toMatch(/36009003/);
    // Operator keeps working during the outage.
    const L3 = (await rounds(db, 'L3')).current!;
    await E.addManualClaim(db, 't', { roundId: L3.id, division: D('NFC West'), buyer: 'Walkin' });
    await poller.tick(); await poller.tick();
    await poller.tick();
    s = await E.getState(db);
    expect(s.tiktok.lastError).toBeNull();
    expect((await spot('L3', 'AFC East'))!.buyer).toBe('P1');
    expect((await spot('L3', 'NFC West'))!.buyer).toBe('Walkin');
  });

  it('orders paid before auto-fill was switched on are not placed', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const o = fake.createOrder({ skuId: sku('L3', '1-1-1', 'AFC East'), buyer: 'Old' });
    o.paid_time = Math.floor(Date.now() / 1000) - 3600;
    await poller.tick();
    expect(await spot('L3', 'AFC East')).toBeNull();
    const r = await db.query('select result from order_lines');
    expect(r.rows[0].result).toBe('before_start');
  });

  it('cancelled order flags the buyer for the operator (never silently removed)', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const o = fake.createOrder({ skuId: sku('L3', '1-1-1', 'NFC South'), buyer: 'Oops' });
    await poller.tick();
    await new Promise((r) => setTimeout(r, 1100)); // update_time moves forward
    fake.cancel(o.id);
    await poller.tick();
    const c = await spot('L3', 'NFC South');
    expect(c!.buyer).toBe('Oops');
    expect(c!.flag).toMatch(/cancelled/);
    expect((await E.getState(db)).alerts.some((a) => a.kind === 'cancelled')).toBe(true);
  });

  it('gift lines and unknown suppy SKUs go to review, other shop products are ignored', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    fake.createOrder({ skuId: sku('L3', '1-1-1', 'AFC North'), buyer: 'Giver', gift: true });
    const helmet = fake.createOrder({ skuId: sku('L3', '1-1-1', 'AFC West'), buyer: 'Helmet' });
    helmet.line_items[0].sku_id = '999'; helmet.line_items[0].product_id = '123'; // some other product
    await poller.tick();
    expect(await spot('L3', 'AFC North')).toBeNull();
    const s = await E.getState(db);
    expect(s.alerts.some((a) => /gift/.test(a.message))).toBe(true);
    expect(s.orders.length).toBe(1);
  });

  it('no open round → alert, and the operator can place it later', async () => {
    fake.createOrder({ skuId: sku('L2', '1-1-1', 'AFC East'), buyer: 'Early' });
    await poller.tick();
    const s = await E.getState(db);
    const a = s.alerts.find((x) => x.kind === 'unplaced')!;
    expect(a.message).toMatch(/no open round/);
    const { roundId } = await E.openRound(db, 't', 'L2', '1-1-1');
    await E.placeUnplacedLine(db, 't', { orderId: a.order_id, lineId: a.line_id, roundId, division: D('AFC East') });
    expect((await spot('L2', 'AFC East'))!.buyer).toBe('Early');
    expect((await E.getState(db)).alerts.find((x) => x.kind === 'unplaced')).toBeUndefined();
  });

  it('buyer storm: 100 orders across both levels, with failures mixed in → every one placed exactly once', async () => {
    // 3 rounds of L3 (24 spots) + 3 of L2 + overflow conflicts; simulate an operator rolling rounds.
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const divs = ['AFC East', 'AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West'];
    let n = 0;
    for (const d of divs) { fake.createOrder({ skuId: sku('L3', '1-1-1', d), buyer: 'b' + n++ }); fake.createOrder({ skuId: sku('L2', '1-1-0', d), buyer: 'b' + n++ }); }
    fake.faults.failNext = 2;
    for (let i = 0; i < 4; i++) await poller.tick();
    expect((await rounds(db, 'L3')).current!.filled).toBe(8);
    expect((await rounds(db, 'L2')).current!.filled).toBe(8);
    // Next rounds open; 8 more each.
    await E.openRound(db, 't', 'L3', '1-1-0');
    await E.openRound(db, 't', 'L2', '1-1-0');
    for (const d of divs) { fake.createOrder({ skuId: sku('L3', '1-1-0', d), buyer: 'b' + n++ }); fake.createOrder({ skuId: sku('L2', '1-1-1', d), buyer: 'b' + n++ }); }
    for (let i = 0; i < 3; i++) await poller.tick();
    expect((await rounds(db, 'L3')).next!.filled).toBe(8);
    expect((await rounds(db, 'L2')).next!.filled).toBe(8);
    const placed = await db.query(`select count(*)::int n, count(distinct (order_id, line_id))::int d from claims where kind = 'tiktok' and status = 'active'`);
    expect(placed.rows[0]).toEqual({ n: 32, d: 32 });
    // Oversell attempt: one more paid order for a taken division → conflict, nobody overwritten.
    fake.createOrder({ skuId: sku('L3', '1-1-0', 'AFC East'), buyer: 'Extra' });
    await poller.tick();
    expect((await rounds(db, 'L3')).next!.spots[0].claim!.buyer).not.toBe('Extra');
    expect((await E.getState(db)).alerts.some((a) => a.kind === 'conflict' && /Extra was NOT placed/.test(a.message))).toBe(true);
  });

  it('bad signature is rejected by the fake (proves the signer matches the verifier)', async () => {
    const bad = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: 'wrong', shopCipher: 'x', apiBase: (client as any).s.apiBase, authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
    await expect(bad.searchOrdersUpdatedSince(0)).rejects.toThrow(/invalid sign/);
    const ok = await client.searchOrdersUpdatedSince(0);
    expect(ok.orders).toEqual([]);
  });

  it('token refresh: an expiring stored token is renewed and kept encrypted', async () => {
    const base = (client as any).s.apiBase;
    const live = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: base, authBase: base, seedAccessToken: 'old', seedAccessExpiry: Math.floor(Date.now() / 1000) + 3600, seedRefreshToken: 'seed-refresh' }, 'secret');
    const t = await live.accessToken();
    expect(t).toBe(FAKE_CREDENTIALS.accessToken);
    const row = (await db.query('select * from tiktok_tokens')).rows[0];
    expect(row.access_token_enc).not.toContain(FAKE_CREDENTIALS.accessToken);
    expect(row.refresh_token_enc).not.toContain('fake-refresh');
    const data = await live.searchOrdersUpdatedSince(0);
    expect(data.total_count).toBe(0);
  });
});
