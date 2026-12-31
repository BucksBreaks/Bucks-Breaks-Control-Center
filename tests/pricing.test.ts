import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as P from '../src/pricing.js';
import * as S from '../src/sales.js';
import * as E from '../src/engine.js';
import { LISTINGS, RETIRED_LISTINGS } from '../src/catalog.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { freshDb, expectUserError } from './helpers.js';

let db: Db, fake: FakeTikTokShop, server: FastifyInstance, client: TikTokClient;
beforeEach(async () => {
  db = await freshDb();
  fake = new FakeTikTokShop();
  server = Fastify();
  fake.register(server);
  await server.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(server.server.address() as any).port}/fake-tiktok`;
  client = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: base, authBase: base, seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
});
afterEach(async () => { await server.close(); await db.end(); });

const L3 = LISTINGS.find((l) => l.level === 'L3' && l.format === '1-1-1')!;
const L3b = LISTINGS.find((l) => l.level === 'L3' && l.format === '1-1-0')!;
const change = (price: unknown, mode = 'live', productId = L3.productId) => P.changeListingPrice(db, client, mode, 't', { productId, price }, 5);
const saved = async () => (await S.getSuppyPrices(db))[L3.productId];

describe('change a level price in TikTok', () => {
  it('sets all 8 divisions of that listing only, saves the app price, and never touches stock', async () => {
    await S.setSuppyPrices(db, 't', { [L3.productId]: 10, [L3b.productId]: 8 });
    expect(await P.previewListingPrice(client, 'live', { productId: L3.productId, price: '12.50' })).toMatchObject({ label: 'L3 1-1-1', price: 12.5, current: [10], bigJump: false });
    expect(fake.prices.size).toBe(0); // looking changes nothing
    const r = await change('12.50');
    expect(r.message).toBe('L3 1-1-1 is now $12.50 in TikTok and here.');
    expect([...fake.prices.entries()].sort()).toEqual(L3.skus.map((id) => [id, '12.50']).sort());
    expect(await S.getSuppyPrices(db)).toEqual({ [L3.productId]: 12.5, [L3b.productId]: 8 });
    expect(fake.writes).toEqual([]);
  });

  it('rehearsal changes the practice shop but not the saved prices', async () => {
    await S.setSuppyPrices(db, 't', { [L3.productId]: 10 });
    expect((await change(15, 'rehearsal')).message).toMatch(/practice shop/);
    expect(await saved()).toBe(10);
  });

  it('a promotion or inactive listing: clear message, app price unchanged', async () => {
    await S.setSuppyPrices(db, 't', { [L3.productId]: 10 });
    fake.inPromotion.add(L3.productId);
    await expectUserError(change(12), /did not change.*still shows \$10.*promotion/);
    fake.inPromotion.clear();
    fake.status.set(L3.productId, 'SELLER_DEACTIVATED');
    await expectUserError(change(12), /not active/);
    expect(fake.prices.size).toBe(0);
    expect(await saved()).toBe(10);
  });

  it('an answer lost after TikTok made the change still counts as done', async () => {
    const real = client.setPrice.bind(client);
    client.setPrice = async (...a) => { await real(...a); throw new Error('TikTok did not answer within 10 seconds.'); };
    await change(12);
    expect(await saved()).toBe(12);
  });

  it('refuses bad prices, unknown and retired listings; warns on a big jump', async () => {
    for (const bad of ['', '0', '-5', 'abc', '12.345', '1e3', '99999', null]) await expectUserError(change(bad), /dollar amount|limit/);
    await expectUserError(change(5, 'live', '123'), /Pick one/);
    await expectUserError(change(5, 'live', RETIRED_LISTINGS[0].productId), /Pick one/);
    expect(fake.prices.size).toBe(0);
    expect((await P.previewListingPrice(client, 'live', { productId: L3.productId, price: 100 })).bigJump).toBe(true);
  });
});

describe('saved prices follow TikTok', () => {
  const sync = () => P.syncListingPrices(db, client);
  const sellerCenter = (price: string) => { for (const id of L3.skus) fake.prices.set(id, price); };

  it('picks up a Seller Center change, and does nothing when nothing moved', async () => {
    await E.setTikTokMode(db, 't', 'live');
    expect(await sync()).toBe(true);
    expect(await saved()).toBe(10);
    expect(await sync()).toBe(false);
    sellerCenter('14');
    expect(await sync()).toBe(true);
    expect(await saved()).toBe(14);
    expect(fake.writes).toEqual([]);
  });

  it('only runs while Live', async () => {
    expect(await sync()).toBe(false);
    await E.setTikTokMode(db, 't', 'rehearsal');
    expect(await sync()).toBe(false);
    expect(await S.getSuppyPrices(db)).toEqual({});
  });

  it('keeps the last price and says so when TikTok cannot be read, then clears the note', async () => {
    await E.setTikTokMode(db, 't', 'live');
    await sync();
    fake.faults.failNext = LISTINGS.length;
    await sync();
    expect(await saved()).toBe(10);
    expect((await E.getState(db)).suppyPriceNotes).toHaveLength(LISTINGS.length);
    await sync();
    expect((await E.getState(db)).suppyPriceNotes).toEqual([]);
  });

  it('a price changed here while TikTok was being read is not put back to the old one', async () => {
    await E.setTikTokMode(db, 't', 'live');
    await S.setSuppyPrices(db, 't', { [L3.productId]: 9 });
    const real = client.getProduct.bind(client);
    let once = true;
    client.getProduct = async (id) => {
      const p = await real(id);
      if (id === L3.productId && once) { once = false; await change(20); }
      return p;
    };
    await sync();
    expect(await saved()).toBe(20);
  });
});
