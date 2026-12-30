import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { OrderPoller } from '../src/tiktok/poller.js';
import { verifyWebhook } from '../src/tiktok/sign.js';
import { freshDb, D, rounds } from './helpers.js';

const KEY = 'app-key-1', SECRET = 'app-secret-1';
const sign = (body: string) => createHmac('sha256', SECRET).update(KEY + body).digest('hex');

let db: Db, app: FastifyInstance, fake: FakeTikTokShop, poller: OrderPoller, nudges: number;

beforeEach(async () => {
  db = await freshDb();
  const base = loadConfig({});
  const config = { ...base, consolePasscode: 'pw', tiktok: { ...base.tiktok, appKey: KEY, appSecret: SECRET } };
  fake = new FakeTikTokShop();
  const rehearsal = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: '', authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
  // A long regular interval: only the webhook can make the order show up within the test's wait.
  poller = new OrderPoller(db, { live: null, rehearsal }, 60000);
  nudges = 0;
  app = await buildApp({ db, config, fake, clients: { live: null, rehearsal }, onOrderWebhook: (orderId) => { nudges++; if (orderId) poller.fetchOrders([orderId]); poller.nudge(); } });
  await app.listen({ port: 0, host: '127.0.0.1' });
  (rehearsal as any).s.apiBase = `http://127.0.0.1:${(app.server.address() as any).port}/fake-tiktok`;
  await E.setTikTokMode(db, 't', 'rehearsal');
});
afterEach(async () => { poller.stop(); await app.close(); await db.end(); });

describe('TikTok order webhook', () => {
  it('checks the signature the way the old Worker did', () => {
    const body = '{"type":1,"data":{"order_id":"123"}}';
    expect(verifyWebhook(sign(body), body, KEY, SECRET)).toBe(true);
    expect(verifyWebhook(sign(body).toUpperCase(), body, KEY, SECRET)).toBe(true);
    expect(verifyWebhook(sign(body), body + ' ', KEY, SECRET)).toBe(false);
    expect(verifyWebhook('abc', body, KEY, SECRET)).toBe(false);
    expect(verifyWebhook(sign(body), body, '', '')).toBe(false);
  });

  it('refuses unsigned or wrongly signed calls without a passcode check, and does not trigger a read', async () => {
    const body = JSON.stringify({ type: 1, data: { order_id: '5770000000000001' } });
    const bad = await app.inject({ method: 'POST', url: '/api/tiktok/webhook', headers: { 'content-type': 'application/json', authorization: 'f'.repeat(64) }, payload: body });
    expect(bad.statusCode).toBe(401);
    const none = await app.inject({ method: 'POST', url: '/api/tiktok/webhook', headers: { 'content-type': 'application/json' }, payload: body });
    expect(none.statusCode).toBe(401);
    expect(nudges).toBe(0);
  });

  it('a signed webhook makes a paid buyer appear right away, without waiting for the next regular check', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    poller.start();
    await new Promise((r) => setTimeout(r, 900)); // first regular pass done; the next is a minute away
    fake.createOrder({ skuId: fake.skuFor('L3', '1-1-1', 'NFC East'), buyer: 'FastBuyer' });
    const body = JSON.stringify({ type: 1, tts_notification_id: 'n1', data: { order_id: '1', order_status: 'AWAITING_SHIPMENT' } });
    const t0 = Date.now();
    const res = await app.inject({ method: 'POST', url: '/api/tiktok/webhook', headers: { 'content-type': 'application/json', authorization: sign(body) }, payload: body });
    expect(res.statusCode).toBe(200);
    let claim: any = null;
    while (!claim && Date.now() - t0 < 5000) {
      await new Promise((r) => setTimeout(r, 50));
      claim = (await rounds(db, 'L3')).current!.spots[D('NFC East')].claim;
    }
    expect(claim?.buyer).toBe('FastBuyer');
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('a burst of webhooks shares checks instead of hammering TikTok', async () => {
    poller.start();
    await new Promise((r) => setTimeout(r, 900));
    let calls = 0;
    const spy = (poller as any).clients.rehearsal;
    const realSearch = spy.searchOrdersUpdatedSince.bind(spy);
    spy.searchOrdersUpdatedSince = (...a: any[]) => { calls++; return realSearch(...a); };
    for (let i = 0; i < 20; i++) poller.nudge();
    await new Promise((r) => setTimeout(r, 1000));
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(calls).toBeLessThanOrEqual(2);
  });

  it('Settings button: points TikTok order alerts at this server and confirms it (practice shop)', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { passcode: 'pw' } });
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const headers = { cookie, host: 'bucks.example.com', 'x-forwarded-proto': 'https' };
    fake.webhooks.set('ORDER_STATUS_CHANGE', 'https://old-worker.example.workers.dev/');
    const before = (await app.inject({ method: 'GET', url: '/api/tiktok/webhook-status?target=rehearsal', headers })).json();
    expect(before).toMatchObject({ ours: 'https://bucks.example.com/api/tiktok/webhook', current: 'https://old-worker.example.workers.dev/', pointsHere: false });
    const reg = await app.inject({ method: 'POST', url: '/api/tiktok/webhook-register', headers, payload: { target: 'rehearsal' } });
    expect(reg.statusCode).toBe(200);
    expect(reg.json()).toMatchObject({ pointsHere: true, before: 'https://old-worker.example.workers.dev/' });
    expect(fake.webhooks.get('ORDER_STATUS_CHANGE')).toBe('https://bucks.example.com/api/tiktok/webhook');
    const unauth = await app.inject({ method: 'POST', url: '/api/tiktok/webhook-register', payload: { target: 'rehearsal' } });
    expect(unauth.statusCode).toBe(401);
  });

  it('an alert with an order ID reads that order directly, even while TikTok search still lags', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    poller.start();
    await new Promise((r) => setTimeout(r, 900));
    const o = fake.createOrder({ skuId: fake.skuFor('L3', '1-1-1', 'AFC South'), buyer: 'DirectBuyer' });
    fake.hiddenFromSearch.add(o.id);
    const body = JSON.stringify({ type: 1, tts_notification_id: 'n2', data: { order_id: o.id, order_status: 'AWAITING_SHIPMENT' } });
    const t0 = Date.now();
    const res = await app.inject({ method: 'POST', url: '/api/tiktok/webhook', headers: { 'content-type': 'application/json', authorization: sign(body) }, payload: body });
    expect(res.statusCode).toBe(200);
    let claim: any = null;
    while (!claim && Date.now() - t0 < 4000) {
      await new Promise((r) => setTimeout(r, 50));
      claim = (await rounds(db, 'L3')).current!.spots[D('AFC South')].claim;
    }
    expect(claim?.buyer).toBe('DirectBuyer');
    expect(fake.detailCalls).toBeGreaterThanOrEqual(1);
  });
});
