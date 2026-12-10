// Division order used everywhere in the app (matches the old ENTRY sheet order).
export const DIVISIONS = [
  'AFC East', 'AFC North', 'AFC South', 'AFC West',
  'NFC East', 'NFC North', 'NFC South', 'NFC West',
] as const;

export interface CatalogEntry { productId: string; skuId: string; level: string; format: string; division: number }
export interface Listing { level: string; format: string; productId: string; skus: string[] }

// TikTok listings. SKU order inside each product follows TikTok's variant order:
// AFC North, AFC South, AFC East, AFC West, NFC North, NFC South, NFC East, NFC West.
// Source: verified catalog from the previous integration (Reference/03, bbDivisionCatalog_).
// Product and SKU IDs are public listing identifiers, not secrets. Always strings.
const SKU_ORDER = ['AFC North', 'AFC South', 'AFC East', 'AFC West', 'NFC North', 'NFC South', 'NFC East', 'NFC West'];

export const LISTINGS: Listing[] = [
  { level: 'L3', format: '1-1-0', productId: '1732808852751880540', skus: ['1732808865795314012','1732808865795379548','1732808865795445084','1732808865795510620','1732808865795576156','1732808865795641692','1732808865795707228','1732808865795772764'] },
  { level: 'L3', format: '1-1-1', productId: '1732738898522181980', skus: ['1732738917979558236','1732738917979623772','1732738917979689308','1732738917979754844','1732738917979820380','1732738917979885916','1732738917979951452','1732738917980016988'] },
  { level: 'L2', format: '1-1-0', productId: '1732676338168271196', skus: ['1732676340413993308','1732676340414058844','1732676340414124380','1732676340414189916','1732676340414255452','1732676340414320988','1732676340414386524','1732676340414452060'] },
  { level: 'L2', format: '1-1-1', productId: '1732595223411462492', skus: ['1732595231089201500','1732595231089267036','1732595231089332572','1732595231089398108','1732595231089463644','1732595231089529180','1732595231089594716','1732595231089660252'] },
  { level: 'L1', format: 'MAIN', productId: '1732587204315025756', skus: ['1732587187494293852','1732587187494359388','1732587187494424924','1732587187494490460','1732587187494555996','1732587187494621532','1732587187494687068','1732587187494752604'] },
];

export const WAREHOUSE_ID = '7644432494744798990';

/** Every SKU for a level + division across that level's listings (e.g. both the 1-1-1 and 1-1-0 listing). */
export function skusFor(level: string, division: number): { productId: string; skuId: string }[] {
  return [...SKU_MAP.values()].filter((e) => e.level === level && e.division === division).map((e) => ({ productId: e.productId, skuId: e.skuId }));
}

/** Which suppy listing a round sells on by default: MAIN for L1, 1-1-0 when the format has a 0 in it, else 1-1-1. */
export function defaultListingFormat(level: string, roundFormat: string): string {
  const own = LISTINGS.filter((l) => l.level === level);
  if (own.length === 1) return own[0].format;
  return /(^|-)0(-|$)/.test(roundFormat) && own.some((l) => l.format === '1-1-0') ? '1-1-0' : '1-1-1';
}

export const SKU_MAP: Map<string, CatalogEntry> = new Map();
for (const l of LISTINGS) {
  l.skus.forEach((skuId, i) => {
    const division = DIVISIONS.indexOf(SKU_ORDER[i] as (typeof DIVISIONS)[number]);
    if (SKU_MAP.has(skuId)) throw new Error('Duplicate SKU in catalog: ' + skuId);
    SKU_MAP.set(skuId, { productId: l.productId, skuId, level: l.level, format: l.format, division });
  });
}
