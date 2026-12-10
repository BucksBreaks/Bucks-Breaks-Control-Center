import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import * as B from '../src/boxbreak.js';
import * as RS from '../src/restock.js';
import { FakeTikTokShop, FAKE_CREDENTIALS, FAKE_DIV_PRODUCT, FAKE_DIV_SKUS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { LISTINGS, SKU_MAP, defaultListingFormat } from '../src/catalog.js';
import { freshDb, D, rounds, fillRound, expectUserError } from './helpers.js';

let db: Db, fake: FakeTikTokShop, server: FastifyInstance, client: TikTokClient;

beforeEach(async () => {
  db = await freshDb();
  fake = new FakeTikTokShop();
  for (const k of fake.stock.keys()) fake.stock.set(k, 0); // shop starts sold out, like after a round
  server = Fastify();
  fake.register(server);
  await server.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(server.server.address() as any).port}/fake-tiktok`;
  client = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: base, authBase: base, seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
  await E.setTikTokMode(db, 't', 'rehearsal');
});
afterEach(async () => { await server.close(); await db.end(); });

const listing = (level: string, format: string) => LISTINGS.find((l) => l.level === level && l.format === format)!;
/** Stock of one listing in division order (AFC East … NFC West). */
const stockOn = (level: string, format: string) => {
  const l = listing(level, format);
  const byDiv: number[] = [];
  for (const sku of l.skus) byDiv[SKU_MAP.get(sku)!.division] = fake.stock.get(sku)!;
  return byDiv;
};
const restock = (roundId: number, l?: string) => RS.restockSuppy(db, client, 'rehearsal', 't', { roundId, listing: l });

describe('Restock in TikTok: suppy', () => {
  it('open spots → 1 on the chosen listing, taken and plucked spots → 0, other listing → 0; buyers unchanged', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    const L2 = (await rounds(db, 'L2')).current!;
    await E.addManualClaim(db, 't', { roundId: L2.id, division: D('AFC East'), buyer: 'Cash' });
    await E.reserveSpot(db, 't', { sourceRoundId: L3.id, targetRoundId: L2.id, division: D('NFC West') });
    fake.stock.set(listing('L2', '1-1-0').skus[0], 1); // stray stock on the other listing
    const before = JSON.stringify((await rounds(db, 'L2')).current!.spots);

    const r = await restock(L2.id);
    expect(r.stocked).toEqual(['AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South']);
    expect(r.zeroed).toEqual(['AFC East', 'NFC West']);
    expect(r.message).toMatch(/L2 restocked \(practice shop\): 6 open spots on the 1-1-1 listing, 1-1-0 listing set to 0/);
    expect(stockOn('L2', '1-1-1')).toEqual([0, 1, 1, 1, 1, 1, 1, 0]);
    expect(stockOn('L2', '1-1-0')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(stockOn('L3', '1-1-1')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]); // other levels untouched
    expect(fake.writes.every((w) => w.quantity === 0 || w.quantity === 1)).toBe(true);
    const after = (await rounds(db, 'L2')).current!;
    expect(JSON.stringify(after.spots)).toBe(before);
    expect(after.restock).toMatchObject({ listing: '1-1-1', stocked: 6, mode: 'rehearsal', ok: true });
  });

  it('picks the 1-1-0 listing for a format with a 0, Main for L1, and lets the operator choose', async () => {
    expect(defaultListingFormat('L3', '1-1-0')).toBe('1-1-0');
    expect(defaultListingFormat('L3', '1-0-0')).toBe('1-1-0');
    expect(defaultListingFormat('L3', '1-1-2')).toBe('1-1-1');
    expect(defaultListingFormat('L1', '3')).toBe('MAIN');
    await E.openRound(db, 't', 'L3', '1-1-0');
    const L3 = (await rounds(db, 'L3')).current!;
    await restock(L3.id);
    expect(stockOn('L3', '1-1-0')).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(stockOn('L3', '1-1-1')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    await restock(L3.id, '1-1-1'); // operator switches listing
    expect(stockOn('L3', '1-1-1')).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(stockOn('L3', '1-1-0')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    await E.openRound(db, 't', 'L1', '3');
    await restock((await rounds(db, 'L1')).current!.id);
    expect(stockOn('L1', 'MAIN')).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('only the round being sold: next round only once the current one is full', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const cur = (await rounds(db, 'L3')).current!;
    await fillRound(db, cur.id, 'c', [5]);
    await E.openRound(db, 't', 'L3', '1-1-1');
    const next = (await rounds(db, 'L3')).next!;
    await expectUserError(restock(cur.id), /Restock the NEXT round instead/);
    await expectUserError(restock(next.id), /still has 1 open spot/);
    expect(fake.writes.length).toBe(0);
    await E.addManualClaim(db, 't', { roundId: cur.id, division: 5, buyer: 'last' });
    await restock(next.id);
    expect(stockOn('L3', '1-1-1')).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('nothing open → refused; TikTok error → nothing recorded; inactive listing → heads-up', async () => {
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L2 = (await rounds(db, 'L2')).current!;
    fake.faults.failNext = 1;
    await expect(restock(L2.id)).rejects.toThrow(/36009003/);
    expect((await rounds(db, 'L2')).current!.restock).toBeNull();
    fake.status.set(listing('L2', '1-1-1').productId, 'SELLER_DEACTIVATED');
    const r = await restock(L2.id);
    expect(r.listingActive).toBe(false);
    expect(r.message).toMatch(/not active in TikTok/);
    await fillRound(db, L2.id, 'x');
    await expectUserError(restock(L2.id), /Nothing to restock/);
  });

  it('a buyer typed in while the restock is being written goes straight back to 0', async () => {
    await E.openRound(db, 't', 'L3', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    fake.faults.delayMs = 150;
    const p = restock(L3.id);
    await new Promise((r) => setTimeout(r, 60)); // during the first TikTok read
    await E.addManualClaim(db, 't', { roundId: L3.id, division: D('NFC East'), buyer: 'Quick' });
    const r = await p;
    fake.faults.delayMs = 0;
    expect(stockOn('L3', '1-1-1')).toEqual([1, 1, 1, 1, 0, 1, 1, 1]);
    expect(r.zeroed).toEqual(['NFC East']);
    expect((await rounds(db, 'L3')).current!.spots[D('NFC East')].claim!.stockDone).toBe(true);
  });

  it('never writes more than 1', async () => {
    await expect(client.setStock(listing('L3', '1-1-1').productId, [{ skuId: listing('L3', '1-1-1').skus[0], quantity: 2 as any }], '1')).rejects.toThrow(/only be set to 0 or 1/);
    expect(fake.writes.length).toBe(0);
  });
});

describe('Restock in TikTok: divisional break', () => {
  const divStock = () => FAKE_DIV_SKUS.map((t) => fake.stock.get(t.id));
  beforeEach(async () => { await B.setTeamListing(db, 't', await B.readTeamListing(client, FAKE_DIV_PRODUCT, 'rehearsal', 'divisions'), 'divisions'); });

  it('open divisions → 1, owned → 0; owners unchanged; works again after the next break', async () => {
    await B.assignTeam(db, 't', { kind: 'divisions', team: 'AFC West', buyer: 'Hel', how: 'bought', payment: 'offplatform' });
    const r = await RS.restockBoard(db, client, 'rehearsal', 't', 'divisions');
    expect(r.stocked.length).toBe(7);
    expect(r.zeroed).toEqual(['AFC West']);
    expect(divStock()).toEqual([1, 1, 1, 0, 1, 1, 1, 1]);
    const box = await B.getBoxState(db);
    expect(box.div.items.find((x) => x.abbr === 'AFC West')!.sale!.buyer).toBe('Hel');
    expect(box.div.restock).toMatchObject({ stocked: 7, mode: 'rehearsal', ok: true });
    await B.newBoxBreak(db, 't', 'divisions');
    await RS.restockBoard(db, client, 'rehearsal', 't', 'divisions');
    expect(divStock()).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('refuses without a listing, in the wrong mode, or when every division is taken', async () => {
    await expectUserError(RS.restockBoard(db, client, 'live', 't', 'divisions'), /read in Rehearsal mode/);
    for (const d of ['AFC East', 'AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West'])
      await B.assignTeam(db, 't', { kind: 'divisions', team: d, buyer: 'b' + d, how: 'bought' });
    await expectUserError(RS.restockBoard(db, client, 'rehearsal', 't', 'divisions'), /Every division is taken/);
    await B.clearTeamListing(db, 't', 'divisions');
    await expectUserError(RS.restockBoard(db, client, 'rehearsal', 't', 'divisions'), /Pick the divisional listing first/);
    expect(fake.writes.length).toBe(0);
  });
});
