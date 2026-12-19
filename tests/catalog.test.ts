import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { freshDb } from './helpers.js';
import type { Db } from '../src/db.js';
import { LISTINGS, RETIRED_LISTINGS, SKU_MAP, DIVISIONS, skusFor, skusByDivision, setListingSkus, unresolvedListings } from '../src/catalog.js';
import { loadListingSkus, carryRetiredPrices } from '../src/tiktok/skus.js';

const L3 = () => LISTINGS.find((l) => l.level === 'L3' && l.format === '1-1-1')!;
// TikTok's variant order differs from ours, and names can carry extra words.
const NAMES = ['AFC NORTH', 'AFC South', 'AFC East Division', 'AFC West', 'NFC North', 'NFC South', 'NFC East', 'NFC West'];
const product = (names: string[], base = 1733000000000000000n) => ({ skus: names.map((n, i) => ({ id: String(base + BigInt(i)), sales_attributes: [{ name: 'Division', value_name: n }] })) });
const unload = (l: { skus: string[] }) => { for (const s of l.skus) SKU_MAP.delete(s); l.skus = []; };

describe('suppy catalog: new listings replacing frozen ones', () => {
  let db: Db;
  beforeAll(async () => { db = await freshDb(); });
  afterAll(async () => { await db.end(); });

  it('uses the new L3 and L2 1-1-1 product IDs', () => {
    expect(L3().productId).toBe('1732985523263410524');
    expect(LISTINGS.find((l) => l.level === 'L2' && l.format === '1-1-1')!.productId).toBe('1732985547767648604');
  });

  it('keeps frozen listings for old orders but never restocks them', () => {
    const old = RETIRED_LISTINGS[0];
    const e = SKU_MAP.get(old.skus[0])!;
    expect(e.retired).toBe(true);
    expect(e.level).toBe(old.level);
    for (let d = 0; d < 8; d++) expect(skusFor(old.level, d).some((s) => s.productId === old.productId)).toBe(false);
  });

  it('matches variants to divisions by name, in any order', () => {
    const byDiv = skusByDivision(product(NAMES));
    expect(byDiv[DIVISIONS.indexOf('AFC North')]).toBe('1733000000000000000');
    expect(byDiv[DIVISIONS.indexOf('AFC East')]).toBe('1733000000000000002');
    expect(byDiv[DIVISIONS.indexOf('NFC West')]).toBe('1733000000000000007');
  });

  it('refuses a listing with a missing or doubled division', () => {
    expect(() => skusByDivision(product(NAMES.slice(0, 7)))).toThrow(/no variant for NFC West/);
    expect(() => skusByDivision(product([...NAMES.slice(0, 7), 'AFC West']))).toThrow(/two variants for AFC West/);
  });

  it('loads SKUs from TikTok at startup, saves them, and uses the saved copy when TikTok is down', async () => {
    const before = [...L3().skus];
    const all = () => LISTINGS.filter((l) => l.skus.length === 0);
    unload(L3());
    expect(unresolvedListings()).toEqual([L3()]);
    const ok = { getProduct: async () => product(NAMES) } as any;
    expect(await loadListingSkus(db, ok)).toEqual([]);
    expect(SKU_MAP.get('1733000000000000004')).toMatchObject({ level: 'L3', format: '1-1-1', division: DIVISIONS.indexOf('NFC North') });
    expect(skusFor('L3', DIVISIONS.indexOf('NFC North')).map((s) => s.skuId)).toContain('1733000000000000004');

    unload(L3());
    const down = { getProduct: async () => { throw new Error('TikTok timeout'); } } as any;
    expect(await loadListingSkus(db, down)).toEqual([]);
    expect(L3().skus).toHaveLength(8);
    expect(all()).toEqual([]);

    unload(L3());
    await db.query(`update board set catalog_skus = '{}' where id = 1`);
    expect(await loadListingSkus(db, down)).toEqual(['L3 1-1-1: TikTok timeout']);
    setListingSkus(L3().productId, DIVISIONS.map((_, d) => before[['AFC North', 'AFC South', 'AFC East', 'AFC West', 'NFC North', 'NFC South', 'NFC East', 'NFC West'].indexOf(DIVISIONS[d])]));
    expect(L3().skus).toEqual(before);
  });

  it('starts the new listing at the frozen listing\'s saved spot price', async () => {
    const old = RETIRED_LISTINGS[0];
    await db.query('update board set suppy_prices = $1 where id = 1', [JSON.stringify({ [old.productId]: 12 })]);
    await carryRetiredPrices(db);
    const p = (await db.query('select suppy_prices from board where id = 1')).rows[0].suppy_prices;
    expect(p[L3().productId]).toBe(12);
  });
});
