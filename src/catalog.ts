import { UserError } from './format.js';

// Division order used everywhere in the app (matches the old ENTRY sheet order).
export const DIVISIONS = [
  'AFC East', 'AFC North', 'AFC South', 'AFC West',
  'NFC East', 'NFC North', 'NFC South', 'NFC West',
] as const;

export interface CatalogEntry { productId: string; skuId: string; level: string; format: string; division: number; retired?: boolean }
/** skus is empty until the listing's SKU IDs are loaded from TikTok (see resolveSkus / src/tiktok/skus.ts). */
export interface Listing { level: string; format: string; productId: string; skus: string[] }

// TikTok listings. SKU order inside each product follows TikTok's variant order:
// AFC North, AFC South, AFC East, AFC West, NFC North, NFC South, NFC East, NFC West.
// Source: verified catalog from the previous integration (Reference/03, bbDivisionCatalog_).
// Product and SKU IDs are public listing identifiers, not secrets. Always strings.
const SKU_ORDER = ['AFC North', 'AFC South', 'AFC East', 'AFC West', 'NFC North', 'NFC South', 'NFC East', 'NFC West'];

export const LISTINGS: Listing[] = [
  { level: 'L3', format: '1-1-0', productId: '1732808852751880540', skus: ['1732808865795314012','1732808865795379548','1732808865795445084','1732808865795510620','1732808865795576156','1732808865795641692','1732808865795707228','1732808865795772764'] },
  // New listing (18 Dec 2026) after TikTok froze the old one. SKU IDs are read from TikTok at startup.
  { level: 'L3', format: '1-1-1', productId: '1732985523263410524', skus: [] },
  { level: 'L2', format: '1-1-0', productId: '1732676338168271196', skus: ['1732676340413993308','1732676340414058844','1732676340414124380','1732676340414189916','1732676340414255452','1732676340414320988','1732676340414386524','1732676340414452060'] },
  // New listing (18 Dec 2026) after TikTok froze the old one. SKU IDs are read from TikTok at startup.
  { level: 'L2', format: '1-1-1', productId: '1732985547767648604', skus: [] },
  { level: 'L1', format: 'MAIN', productId: '1732587204315025756', skus: ['1732587187494293852','1732587187494359388','1732587187494424924','1732587187494490460','1732587187494555996','1732587187494621532','1732587187494687068','1732587187494752604'] },
];

/**
 * Listings TikTok froze for a violation (18 Dec 2026). Kept only so their past orders still
 * match a level and division. Never restocked, zeroed, priced or checked.
 */
export const RETIRED_LISTINGS: Listing[] = [
  { level: 'L3', format: '1-1-1', productId: '1732738898522181980', skus: ['1732738917979558236','1732738917979623772','1732738917979689308','1732738917979754844','1732738917979820380','1732738917979885916','1732738917979951452','1732738917980016988'] },
  { level: 'L2', format: '1-1-1', productId: '1732595223411462492', skus: ['1732595231089201500','1732595231089267036','1732595231089332572','1732595231089398108','1732595231089463644','1732595231089529180','1732595231089594716','1732595231089660252'] },
];

export const WAREHOUSE_ID = '7644432494744798990';

/** Every SKU for a level + division across that level's listings (e.g. both the 1-1-1 and 1-1-0 listing). */
export function skusFor(level: string, division: number): { productId: string; skuId: string }[] {
  return [...SKU_MAP.values()].filter((e) => !e.retired && e.level === level && e.division === division).map((e) => ({ productId: e.productId, skuId: e.skuId }));
}

/** Which suppy listing a round sells on by default: MAIN for L1, 1-1-0 when the format has a 0 in it, else 1-1-1. */
export function defaultListingFormat(level: string, roundFormat: string): string {
  const own = LISTINGS.filter((l) => l.level === level);
  if (own.length === 1) return own[0].format;
  return /(^|-)0(-|$)/.test(roundFormat) && own.some((l) => l.format === '1-1-0') ? '1-1-0' : '1-1-1';
}

export const SKU_MAP: Map<string, CatalogEntry> = new Map();
function register(l: Listing, retired: boolean) {
  l.skus.forEach((skuId, i) => {
    const division = DIVISIONS.indexOf(SKU_ORDER[i] as (typeof DIVISIONS)[number]);
    if (SKU_MAP.has(skuId)) throw new Error('Duplicate SKU in catalog: ' + skuId);
    SKU_MAP.set(skuId, { productId: l.productId, skuId, level: l.level, format: l.format, division, ...(retired ? { retired: true } : {}) });
  });
}
for (const l of LISTINGS) register(l, false);
for (const l of RETIRED_LISTINGS) register(l, true);

/** Every product ID the suppy has ever sold on (current and retired). */
export const SUPPY_PRODUCT_IDS = new Set([...LISTINGS, ...RETIRED_LISTINGS].map((l) => l.productId));

/** Listings whose SKU IDs haven't been loaded yet. */
export const unresolvedListings = () => LISTINGS.filter((l) => l.skus.length === 0);

/** Throws a clear error if a listing's SKU IDs aren't loaded yet (nothing can be written to it). */
export function requireSkus(l: Listing): void {
  if (l.skus.length !== DIVISIONS.length) throw new UserError(`The ${l.level} ${l.format} listing's TikTok SKUs haven't loaded yet. Check the TikTok tab (Check listings), then try again.`);
}

/**
 * Sets a listing's SKU IDs. byDivision[d] is the SKU for DIVISIONS[d].
 * Replaces any SKUs the listing had (for example practice SKUs used before TikTok answered).
 */
export function setListingSkus(productId: string, byDivision: string[]): void {
  const l = LISTINGS.find((x) => x.productId === productId);
  if (!l) throw new Error('Not a current suppy listing: ' + productId);
  if (byDivision.length !== DIVISIONS.length || new Set(byDivision).size !== DIVISIONS.length || !byDivision.every((s) => /^\d{1,30}$/.test(s))) throw new Error('Need 8 different SKU IDs for ' + productId);
  for (const s of byDivision) { const e = SKU_MAP.get(s); if (e && e.productId !== productId) throw new Error('SKU ' + s + ' already belongs to ' + e.productId); }
  for (const s of l.skus) SKU_MAP.delete(s);
  l.skus = SKU_ORDER.map((name) => byDivision[DIVISIONS.indexOf(name as (typeof DIVISIONS)[number])]);
  register(l, false);
}

const norm = (x: string) => x.toLowerCase().replace(/[^a-z]/g, '');
/**
 * Reads a TikTok product (Get Product response) and returns its SKU IDs by division,
 * matching each variant's name (for example "AFC North") to a division. Throws if any
 * division is missing or matched twice.
 */
export function skusByDivision(product: any): string[] {
  const out: (string | undefined)[] = DIVISIONS.map(() => undefined);
  const problems: string[] = [];
  for (const s of product?.skus ?? []) {
    const name = (s?.sales_attributes ?? []).map((a: any) => String(a?.value_name ?? '')).join(' ');
    const hits = DIVISIONS.map((d, i) => (norm(name).includes(norm(d)) ? i : -1)).filter((i) => i >= 0);
    if (hits.length !== 1) { problems.push(`variant "${name}" doesn't name one division`); continue; }
    if (out[hits[0]]) problems.push(`two variants for ${DIVISIONS[hits[0]]}`);
    out[hits[0]] = String(s.id);
  }
  DIVISIONS.forEach((d, i) => { if (!out[i]) problems.push(`no variant for ${d}`); });
  if (problems.length) throw new Error(problems.join('; '));
  return out as string[];
}

/** Practice SKU IDs for listings TikTok hasn't answered for yet (tests, Rehearsal without live settings). */
export function usePracticeSkus(): void {
  for (const l of unresolvedListings()) {
    const base = 1799100000000000000n + BigInt(LISTINGS.indexOf(l)) * 100n;
    setListingSkus(l.productId, DIVISIONS.map((_, d) => String(base + BigInt(d))));
  }
}
