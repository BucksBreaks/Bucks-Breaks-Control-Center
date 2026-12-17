// Off-platform sales log: every spot, team and division sold off TikTok, plus other items typed in (domes, supplies), grouped by night.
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
export interface Sale { at: string; night: string; buyer: string; what: string; amount: number | null; status: string; otherId?: number; note?: string }

/** The night (6 AM to 6 AM) a moment falls in, as YYYY-MM-DD. */
export function nightOf(d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: NIGHT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(d.getTime())).map((x) => [x.type, x.value]));
  const local = new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
  if (+p.hour < NIGHT_STARTS_HOUR) local.setUTCDate(local.getUTCDate() - 1);
  return local.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- other off-platform sales (domes, supplies, ...)
const ITEM_MAX = 80;

/**
 * Logs something sold off TikTok that is not a spot or a team: a dome, supplies, anything.
 * Goes on tonight's log, or on an earlier night when one is given (logged at 11:59 PM that night).
 */
export async function addOtherSale(db: Db, actor: string, input: any) {
  const item = String(input?.item ?? '').trim().replace(/\s+/g, ' ');
  if (!item) throw new UserError('Type what was sold.');
  if (item.length > ITEM_MAX) throw new UserError(`Keep what was sold under ${ITEM_MAX} letters.`);
  const buyer = String(input?.buyer ?? '').trim().slice(0, 80);
  const note = String(input?.note ?? '').trim().slice(0, 200);
  const qty = input?.qty === undefined || input?.qty === null || input?.qty === '' ? 1 : Number(input.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 999) throw new UserError('Quantity must be a whole number, 1 or more.');
  const price = input?.price === undefined || input?.price === null || input?.price === '' ? NaN : Number(input.price);
  if (!Number.isFinite(price) || price < 0) throw new UserError('Enter the price as a dollar amount.');
  const tonight = nightOf(new Date());
  let night = typeof input?.night === 'string' && input.night ? input.night : tonight;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(night) || isNaN(Date.parse(night))) throw new UserError('Pick a valid night.');
  if (night > tonight) throw new UserError('That night has not happened yet.');
  return boardTx(db, async (tx) => {
    const row = (await tx.query(
      `insert into other_sales (item, buyer, qty, price, amount, note, created_at)
       values ($1, $2, $3, $4, $5, $6, case when $7::text = $8::text then now() else (($7::date + time '23:59') at time zone $9) end)
       returning id`,
      [item, buyer, qty, r2(price), r2(qty * price), note, night, tonight, NIGHT_TIME_ZONE])).rows[0];
    await audit(tx, actor, 'other_sale_add', { id: row.id, item, buyer, qty, price: r2(price), night });
    return { id: row.id as number, night };
  });
}

export async function removeOtherSale(db: Db, actor: string, id: number) {
  return boardTx(db, async (tx) => {
    const r = (await tx.query('update other_sales set removed_at = now() where id = $1 and removed_at is null returning item, buyer, amount', [id])).rows[0];
    if (!r) throw new UserError('That sale is already gone.');
    await audit(tx, actor, 'other_sale_remove', { id, item: r.item, buyer: r.buyer, amount: Number(r.amount) });
    return { ok: true };
  });
}

/** Item names used before, most used first, for quick picks (Dome is always offered). */
export async function recentItems(db: Db): Promise<string[]> {
  const rows = (await db.query(`select item from other_sales where removed_at is null group by item order by count(*) desc, max(created_at) desc limit 12`)).rows;
  const names = rows.map((r: any) => r.item as string);
  return ['Dome', ...names.filter((n) => n.toLowerCase() !== 'dome')];
}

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
  const others = (await db.query(
    `select id, created_at, ${nightSql('created_at')} as night, item, buyer, qty, amount, note
       from other_sales
      where removed_at is null and ($2::text is null or ${nightSql('created_at')} = $2)`, [NIGHT_TIME_ZONE, night])).rows;
  const sales: Sale[] = [
    ...others.map((o: any) => ({
      at: new Date(o.created_at).toISOString(), night: o.night, buyer: o.buyer,
      what: o.qty > 1 ? `${o.qty} × ${o.item}` : o.item,
      amount: Number(o.amount), status: 'ok', otherId: o.id, note: o.note || undefined,
    })),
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
  return { timeZone: NIGHT_TIME_ZONE, startsHour: NIGHT_STARTS_HOUR, tonight: nightOf(new Date()), items: await recentItems(db), nights, night: pick, sales, total: byNight.get(pick ?? '')?.total ?? 0, missing: byNight.get(pick ?? '')?.missing ?? 0 };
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
    ...log.sales.map((s) => [s.night, time(s.at), s.buyer, s.what, s.amount ?? '', s.status === 'bumped' ? 'Bumped: still needs a spot or refund' : s.amount === null ? 'No price recorded' : s.note ?? '']),
    ['', '', '', 'Total', log.total, log.missing ? `${log.missing} without a price` : '']];
  return { name: `off-platform-${log.night ?? 'none'}.csv`, body: rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n' };
}
