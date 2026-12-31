import type { Db } from './db.js';
import { boardTx, audit } from './db.js';
import { UserError } from './format.js';
import { LISTINGS, requireSkus, type Listing } from './catalog.js';
import type { TikTokClient } from './tiktok/client.js';

/**
 * Change a suppy listing's price in TikTok (Bailey, 30 Dec 2026), so nobody needs Seller Center for it.
 * One operator tap and a confirm sets all 8 divisions of one listing to one price. TikTok is read back
 * before the app's own spot price (off-platform and credit spots) follows, so the two never drift apart.
 */

const LOCK = 7005;
const MAX_PRICE = 10_000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const usd = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`;
const labelOf = (l: Listing) => (l.format === 'MAIN' ? `${l.level} Main` : `${l.level} ${l.format}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parse(input: { productId?: unknown; price?: unknown }) {
  const listing = LISTINGS.find((l) => l.productId === String(input?.productId ?? ''));
  if (!listing) throw new UserError('Pick one of the suppy listings.');
  requireSkus(listing);
  const text = String(input?.price ?? '').trim().replace(/^\$/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(text) || Number(text) <= 0) throw new UserError('Enter the new price as a dollar amount, like 12 or 12.50.');
  const price = r2(Number(text));
  if (price > MAX_PRICE) throw new UserError(`${usd(price)} is over the ${usd(MAX_PRICE)} limit here. Check for a typo.`);
  return { listing, price, label: labelOf(listing) };
}

/** The price of each division's SKU on the listing, in TikTok's own reading (before any discount). */
function pricesOn(product: any, listing: Listing): (number | null)[] {
  return listing.skus.map((id) => {
    const p = (product?.skus ?? []).find((s: any) => String(s.id) === id)?.price ?? {};
    const v = p.sale_price ?? p.tax_exclusive_price;
    return v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : r2(Number(v));
  });
}
const distinct = (xs: (number | null)[]) => [...new Set(xs.filter((x): x is number => x !== null))].sort((a, b) => a - b);

async function readListing(client: TikTokClient, listing: Listing, label: string) {
  const product = await client.getProduct(listing.productId).catch((e: any) => {
    throw new UserError(`Could not read the ${label} listing from TikTok (${String(e?.message ?? e).slice(0, 120)}). Nothing was changed.`);
  });
  const have = new Set((product?.skus ?? []).map((s: any) => String(s.id)));
  if (listing.skus.some((id) => !have.has(id))) throw new UserError(`TikTok's ${label} listing doesn't have all 8 divisions. Run Check listings on the TikTok tab. Nothing was changed.`);
  if (product.status && product.status !== 'ACTIVATE') throw new UserError(`The ${label} listing is not active in TikTok, and TikTok only lets prices change on active listings. Activate it in Seller Center first. Nothing was changed.`);
  return product;
}

/** What the change will do, without changing anything. */
export async function previewListingPrice(client: TikTokClient, mode: string, input: { productId?: unknown; price?: unknown }) {
  const { listing, price, label } = parse(input);
  const current = distinct(pricesOn(await readListing(client, listing, label), listing));
  const bigJump = current.some((c) => price >= c * 2 || price <= c / 2);
  return { label, price, current, bigJump, mode };
}

export async function changeListingPrice(db: Db, client: TikTokClient, mode: string, actor: string, input: { productId?: unknown; price?: unknown }, retryMs = 1000) {
  const { listing, price, label } = parse(input);
  const c = await db.connect();
  try {
    if (!(await c.query('select pg_try_advisory_lock($1) as ok', [LOCK])).rows[0].ok) throw new UserError('Another price change is still running. Try again in a few seconds.');
    try {
      const before = await readListing(client, listing, label);
      const from = distinct(pricesOn(before, listing));
      const atPrice = (p: any) => pricesOn(p, listing).every((x) => x === price);

      let failure: string | null = null;
      let done = atPrice(before);
      if (!done) {
        const currency = String(before.skus.find((s: any) => String(s.id) === listing.skus[0])?.price?.currency ?? 'USD');
        try { await client.setPrice(listing.productId, listing.skus, price, currency); }
        catch (e: any) { failure = String(e?.message ?? e).slice(0, 160); }
        // Read back even after an error: a timed-out write may still have gone through.
        let seen: (number | null)[] | null = null;
        for (let i = 0; i < 3 && !done; i++) {
          if (i) await wait(retryMs);
          const after = await client.getProduct(listing.productId).catch(() => null);
          if (after) { seen = pricesOn(after, listing); done = atPrice(after); }
        }
        if (!done) {
          await audit(db, actor, 'listing_price_failed', { listing: label, productId: listing.productId, mode, from, to: price, seen, failure });
          const now = seen ? ` TikTok still shows ${distinct(seen).map(usd).join(' / ') || 'no price'}.` : ' TikTok could not be read back, so check the price in Seller Center.';
          throw new UserError(failure
            ? `The ${label} price did not change. ${failure}.${now} If the listing is in a promotion or flash sale, TikTok blocks price changes until that ends.`
            : `TikTok accepted the ${label} price but isn't showing ${usd(price)} yet.${now} Check it in Seller Center before you sell.`);
        }
      }

      // Practice changes never touch the saved prices: those are used for real credit and off-platform spots.
      if (mode === 'live') {
        await boardTx(db, async (tx) => {
          await tx.query(`update board set suppy_prices = coalesce(suppy_prices, '{}'::jsonb) || jsonb_build_object($1::text, $2::numeric) where id = 1`, [listing.productId, price]);
          await audit(tx, actor, 'listing_price', { listing: label, productId: listing.productId, mode, from, to: price });
        });
      } else await audit(db, actor, 'listing_price', { listing: label, productId: listing.productId, mode, from, to: price });
      return {
        label, price, from,
        message: mode === 'live' ? `${label} is now ${usd(price)} in TikTok and here.` : `${label} is now ${usd(price)} in the practice shop. Real prices were not touched.`,
      };
    } finally { await c.query('select pg_advisory_unlock($1)', [LOCK]).catch(() => {}); }
  } finally { c.release(); }
}
