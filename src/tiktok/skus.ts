import type { Db } from '../db.js';
import type { TikTokClient } from './client.js';
import { LISTINGS, RETIRED_LISTINGS, unresolvedListings, setListingSkus, skusByDivision } from '../catalog.js';

/**
 * Loads the SKU IDs of suppy listings that only have a product ID in the catalog (new listings).
 * Reads each product from live TikTok (read only) and matches variants to divisions by name.
 * What it finds is saved, so a restart while TikTok is down still knows the SKUs.
 * Returns one line per listing it could not load.
 */
export async function loadListingSkus(db: Db, live: TikTokClient | null): Promise<string[]> {
  const problems: string[] = [];
  const cache: Record<string, string[]> = (await db.query('select catalog_skus from board where id = 1')).rows[0]?.catalog_skus ?? {};
  let changed = false;
  for (const l of unresolvedListings()) {
    const name = `${l.level} ${l.format}`;
    let liveProblem: string | null = null;
    if (live) {
      try {
        const byDiv = skusByDivision(await live.getProduct(l.productId));
        setListingSkus(l.productId, byDiv);
        if (JSON.stringify(cache[l.productId]) !== JSON.stringify(byDiv)) { cache[l.productId] = byDiv; changed = true; }
        continue;
      } catch (e: any) { liveProblem = `${name}: ${String(e?.message ?? e).slice(0, 200)}`; }
    }
    if (Array.isArray(cache[l.productId])) {
      try { setListingSkus(l.productId, cache[l.productId]); continue; } catch { /* bad cache: ignore */ }
    }
    problems.push(liveProblem ?? `${name}: TikTok live settings are not on the server.`);
  }
  if (changed) await db.query('update board set catalog_skus = $1 where id = 1', [JSON.stringify(cache)]);
  return problems;
}

/** Keeps retrying in the background (every minute) until every listing's SKUs are loaded. */
export function keepLoadingSkus(db: Db, live: TikTokClient, everyMs = 60_000): () => void {
  let timer: NodeJS.Timeout | null = null;
  const tick = async () => {
    if (!unresolvedListings().length) return;
    const problems = await loadListingSkus(db, live).catch((e) => [String(e?.message ?? e)]);
    if (problems.length) { console.error('Suppy SKUs not loaded yet: ' + problems.join(' | ')); timer = setTimeout(tick, everyMs); }
  };
  timer = setTimeout(tick, everyMs);
  return () => { if (timer) clearTimeout(timer); };
}

/** A new listing replacing a retired one starts with the retired one's saved spot price. */
export async function carryRetiredPrices(db: Db): Promise<void> {
  const prices: Record<string, number> = (await db.query('select suppy_prices from board where id = 1')).rows[0]?.suppy_prices ?? {};
  let changed = false;
  for (const old of RETIRED_LISTINGS) {
    const now = LISTINGS.find((l) => l.level === old.level && l.format === old.format);
    if (now && prices[now.productId] == null && prices[old.productId] != null) { prices[now.productId] = prices[old.productId]; changed = true; }
  }
  if (changed) await db.query('update board set suppy_prices = $1 where id = 1', [JSON.stringify(prices)]);
}
