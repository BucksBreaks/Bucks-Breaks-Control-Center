// Off-platform sales log: every spot, team and division sold off TikTok, grouped by night.
// Also holds the suppy spot prices that off-platform and credit spots use as their amount.
import { Db, Tx, boardTx, audit } from './db.js';
import { DIVISIONS, LISTINGS } from './catalog.js';
import { TEAM_BY_ABBR } from './teams.js';
import { UserError } from './format.js';
import type { TikTokClient } from './tiktok/client.js';

/** A night runs from 6 AM to 6 AM in this time zone, so a stream that goes past midnight stays one night. */
export const NIGHT_TIME_ZONE = process.env.NIGHT_TIME_ZONE || 'America/Chicago';
export const NIGHT_STARTS_HOUR = 6;
export const nightSql = (col: string) => `to_char((${col} at time zone $1) - interval '${NIGHT_STARTS_HOUR} hours', 'YYYY-MM-DD')`;

const r2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- suppy spot prices
export type SuppyPrices = Record<string, number>; // productId -> price

export async function getSuppyPrices(tx: Tx | Db): Promise<SuppyPrices> {
  return (await tx.query('select suppy_prices from board where id = 1')).rows[0]?.suppy_prices ?? {};
}

/**
 * Price of one spot in a round: the listing with the same level and format, else the level's price
 * when all of that level's listings cost the same (Main has one listing whatever its winner count).
 */
export function spotPrice(prices: SuppyPrices, level: string, format: string): number | null {
  const ls = LISTINGS.filter((l) => l.level === level);
  const exact = ls.find((l) => l.format === format);
  if (exact && prices[exact.productId] != null) return Number(prices[exact.productId]);
  const vals = [...new Set(ls.map((l) => prices[l.productId]).filter((p) => p != null).map(Number))];
  return vals.length === 1 ? vals[0] : null;
}

export function suppyPriceRows(prices: SuppyPrices) {
  return LISTINGS.map((l) => ({ productId: l.productId, level: l.level, format: l.format, label: l.format === 'MAIN' ? `${l.level} Main` : `${l.level} ${l.format}`, price: prices[l.productId] ?? null }));
}

/** Reads the five suppy listings from TikTok (read only) and returns each one's spot price. */
export async function readSuppyPrices(client: TikTokClient): Promise<{ prices: SuppyPrices; problems: string[] }> {
  const prices: SuppyPrices = {};
  const problems: string[] = [];
  for (const l of LISTINGS) {
    const name = l.format === 'MAIN' ? `${l.level} Main` : `${l.level} ${l.format}`;
    try {
      const p = await client.getProduct(l.productId);
      const found = [...new Set((p?.skus ?? []).map((s: any) => {
        const pr = s?.price ?? {};
        for (const v of [pr.sale_price, pr.tax_exclusive_price, pr.original_price, pr.amount]) {
          if (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) return r2(Number(v));
        }
        return null;
      }).filter((x: number | null) => x !== null))] as number[];
      if (!found.length) problems.push(`${name}: no price on the listing.`);
      else {
        prices[l.productId] = Math.max(...found);
        if (found.length > 1) problems.push(`${name}: divisions have different prices (${found.map((x) => '$' + x).join(', ')}); using $${Math.max(...found)}.`);
      }
    } catch (e: any) {
      problems.push(`${name}: could not read it (${e?.message ?? 'error'}).`);
    }
  }
  return { prices, problems };
}

export async function setSuppyPrices(db: Db, actor: string, input: unknown) {
  const out: SuppyPrices = {};
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  for (const l of LISTINGS) {
    const v = src[l.productId];
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new UserError('Enter a valid dollar amount for each price.');
    out[l.productId] = r2(n);
  }
  return boardTx(db, async (tx) => {
    await tx.query('update board set suppy_prices = $1 where id = 1', [JSON.stringify(out)]);
    await audit(tx, actor, 'suppy_prices', { prices: suppyPriceRows(out).map((r) => ({ listing: r.label, price: r.price })) });
    return { prices: suppyPriceRows(out) };
  });
}

// ---------------------------------------------------------------- sales log
export interface Sale { at: string; night: string; buyer: string; what: string; amount: number | null; status: string }

async function offPlatformSales(db: Db, night: string | null): Promise<Sale[]> {
  const spots = (await db.query(
    `select c.created_at, ${nightSql('c.created_at')} as night, c.buyer, c.amount, c.status, c.division, r.level, r.seq
       from claims c join rounds r on r.id = c.round_id
      where c.kind = 'manual' and c.payment = 'offplatform' and c.status <> 'removed'
        and ($2::text is null or ${nightSql('c.created_at')} = $2)`, [NIGHT_TIME_ZONE, night])).rows;
  const items = (await db.query(
    `select created_at, ${nightSql('created_at')} as night, buyer, price, team, board, status
       from team_sales
      where kind = 'manual' and payment = 'offplatform' and status in ('active','archived')
        and ($2::text is null or ${nightSql('created_at')} = $2)`, [NIGHT_TIME_ZONE, night])).rows;
  const sales: Sale[] = [
    ...spots.map((c: any) => ({
      at: new Date(c.created_at).toISOString(), night: c.night, buyer: c.buyer,
      what: `${c.level} spot: ${DIVISIONS[c.division] ?? 'Division ' + c.division} (round ${c.seq})`,
      amount: c.amount === null ? null : Number(c.amount), status: c.status === 'bumped' ? 'bumped' : 'ok',
    })),
    ...items.map((s: any) => {
      const t = TEAM_BY_ABBR.get(s.team);
      return {
        at: new Date(s.created_at).toISOString(), night: s.night, buyer: s.buyer,
        what: s.board === 'divisions' ? `Divisional: ${s.team}` : `Team: ${t ? `${t.city} ${t.name}` : s.team}`,
        amount: s.price === null ? null : Number(s.price), status: 'ok',
      };
    }),
  ];
  return sales.sort((a, b) => a.at.localeCompare(b.at));
}

/** The list of nights (newest first) and the sales of one night (the newest when none is given). */
export async function salesLog(db: Db, nightIn?: unknown) {
  const night = typeof nightIn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nightIn) ? nightIn : null;
  const all = await offPlatformSales(db, null);
  const byNight = new Map<string, { night: string; count: number; total: number; missing: number }>();
  for (const s of all) {
    const n = byNight.get(s.night) ?? { night: s.night, count: 0, total: 0, missing: 0 };
    n.count++;
    if (s.amount === null) n.missing++; else n.total = r2(n.total + s.amount);
    byNight.set(s.night, n);
  }
  const nights = [...byNight.values()].sort((a, b) => b.night.localeCompare(a.night));
  const pick = night ?? nights[0]?.night ?? null;
  const sales = pick ? all.filter((s) => s.night === pick) : [];
  return { timeZone: NIGHT_TIME_ZONE, startsHour: NIGHT_STARTS_HOUR, nights, night: pick, sales, total: byNight.get(pick ?? '')?.total ?? 0, missing: byNight.get(pick ?? '')?.missing ?? 0 };
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // never let a name run as a spreadsheet formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function salesCsv(db: Db, night: unknown) {
  const log = await salesLog(db, night);
  const time = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: NIGHT_TIME_ZONE, month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const rows: unknown[][] = [['Night', 'Time', 'Buyer', 'What', 'Amount', 'Note'],
    ...log.sales.map((s) => [s.night, time(s.at), s.buyer, s.what, s.amount ?? '', s.status === 'bumped' ? 'Bumped: still needs a spot or refund' : s.amount === null ? 'No price recorded' : '']),
    ['', '', '', 'Total', log.total, log.missing ? `${log.missing} without a price` : '']];
  return { name: `off-platform-${log.night ?? 'none'}.csv`, body: rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n' };
}
