// Round history: every suppy round (open, finished or cleared) with who had each division and who won the flips.
// Read only. Nothing is ever deleted from the suppy: finishing, clearing or removing a round keeps its buyers.
import type { Db } from './db.js';
import { DIVISIONS } from './catalog.js';
import { TEAMS } from './teams.js';
import { NIGHT_TIME_ZONE, nightSql } from './sales.js';

const kindLabel = (c: any) => c.kind === 'tiktok' ? 'TikTok' : c.kind === 'transfer' ? 'Winner' : c.kind === 'reserved' ? 'Pluck'
  : c.payment === 'credit' ? 'Credit' : c.payment === 'offplatform' ? 'Off-platform' : 'Manual';

/** Nights that had rounds (newest first) and every round opened that night (newest first). */
export async function roundHistory(db: Db, nightIn?: unknown) {
  const want = typeof nightIn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nightIn) ? nightIn : null;
  const nights = (await db.query(
    `select ${nightSql('created_at')} as night, count(*)::int as rounds from rounds group by 1 order by 1 desc`, [NIGHT_TIME_ZONE])).rows;
  const night: string | null = want ?? nights[0]?.night ?? null;
  if (!night) return { timeZone: NIGHT_TIME_ZONE, nights: [], night: null, rounds: [] };
  const rounds = (await db.query(
    `select id, level, seq, status, format, cleared, created_at, completed_at from rounds
      where ${nightSql('created_at')} = $2 order by created_at desc, id desc`, [NIGHT_TIME_ZONE, night])).rows;
  const ids = rounds.map((r) => r.id);
  const claims = ids.length ? (await db.query(
    `select id, round_id, division, kind, buyer, payment, status, removed_reason, created_at from claims
      where round_id = any($1) and status in ('active','bumped','removed') order by id`, [ids])).rows : [];
  const cards = ids.length ? (await db.query(`select round_id, card_no, division, credit, team, winner from cards where round_id = any($1) and division is not null order by card_no`, [ids])).rows : [];
  return {
    timeZone: NIGHT_TIME_ZONE, nights, night,
    rounds: rounds.map((r) => {
      const mine = claims.filter((c) => c.round_id === r.id);
      const holder = (d: number) => mine.find((c) => c.division === d && c.status === 'active' && c.kind !== 'reserved')?.buyer ?? null;
      return {
        id: r.id, level: r.level, seq: r.seq, format: r.format, openedAt: r.created_at, endedAt: r.completed_at,
        state: r.status === 'current' ? 'Current' : r.status === 'next' ? 'Next' : r.cleared ? 'Cleared' : 'Finished',
        spots: DIVISIONS.map((name, d) => {
          // The buyer who holds (or held) the spot; a pluck only when nobody else did.
          const held = mine.filter((c) => c.division === d && c.status === 'active');
          const c = held.find((x) => x.kind !== 'reserved') ?? held[0] ?? null;
          return { division: name, buyer: c?.kind === 'reserved' ? null : c?.buyer ?? null, how: c ? kindLabel(c) : null };
        }),
        removed: mine.filter((c) => c.status === 'removed' && c.kind !== 'reserved').map((c) => ({ division: DIVISIONS[c.division], buyer: c.buyer, why: c.removed_reason })),
        bumped: mine.filter((c) => c.status === 'bumped').map((c) => ({ division: DIVISIONS[c.division], buyer: c.buyer })),
        flips: cards.filter((c) => c.round_id === r.id).map((c) => ({ card: c.card_no, division: DIVISIONS[c.division], winner: c.winner ?? holder(c.division), credit: c.credit === null ? null : Number(c.credit), team: c.team ?? null })),
      };
    }),
  };
}

// ---------------------------------------------------------------- box break history
const saleHow = (s: any) => s.kind === 'tiktok' ? 'TikTok' : s.kind === 'suppy' ? 'Main credit'
  : s.payment === 'credit' ? 'Credit' : s.payment === 'offplatform' ? 'Off-platform' : 'Manual';

/**
 * Break history: every box break (Teams and Divisionals), one night at a time, with each team's buyer and hits.
 * A break is the set of owners archived together by "Start next box break"; the board still selling is the open break.
 * A break belongs to the night it was ripped: the night "Start next box break" closed it (the open board: tonight),
 * even when its spots sold days before. Read only.
 */
export async function breakHistory(db: Db, nightIn?: unknown) {
  const want = typeof nightIn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nightIn) ? nightIn : null;
  // One row per break: archived ones keyed by archived_at, the open board by a null key.
  const groups = (await db.query(
    `select board, archived_at, archived_at::text as stamp, ${nightSql('coalesce(archived_at, now())')} as night, min(created_at) as first_at,
            bool_and(last_break_done) as done
       from team_sales where status in ('active','archived')
      group by board, archived_at`, [NIGHT_TIME_ZONE])).rows;
  const nightsMap = new Map<string, number>();
  for (const g of groups) nightsMap.set(g.night, (nightsMap.get(g.night) ?? 0) + 1);
  const nights = [...nightsMap].map(([night, breaks]) => ({ night, breaks })).sort((a, b) => (a.night < b.night ? 1 : -1));
  const night: string | null = want ?? nights[0]?.night ?? null;
  if (!night) return { timeZone: NIGHT_TIME_ZONE, nights: [], night: null, breaks: [] };
  // The newest archived break per board that isn't marked done is the one still being ripped.
  const latest = new Map<string, any>();
  for (const g of groups) if (g.archived_at && (!latest.has(g.board) || g.archived_at > latest.get(g.board).archived_at)) latest.set(g.board, g);
  const tonight = groups.filter((g) => g.night === night)
    .sort((a, b) => ((a.archived_at ? +new Date(a.archived_at) : Infinity) - (b.archived_at ? +new Date(b.archived_at) : Infinity)) || +new Date(a.first_at) - +new Date(b.first_at));
  const stamps = tonight.filter((g) => g.stamp).map((g) => g.stamp);
  const rows = (await db.query(
    `select *, archived_at::text as stamp from team_sales where status = 'active' or (status = 'archived' and archived_at::text = any($1::text[])) order by id`, [stamps])).rows;
  const seq: Record<string, number> = {};
  const breaks = tonight.map((g) => {
    const kind = g.board === 'divisions' ? 'divisions' : 'teams';
    seq[kind] = (seq[kind] ?? 0) + 1;
    const mine = rows.filter((x) => x.board === g.board && (g.stamp ? x.status === 'archived' && x.stamp === g.stamp : x.status === 'active'));
    const state = !g.archived_at ? 'Selling' : !g.done && latest.get(g.board) === g ? 'Ripping' : 'Done';
    const items = kind === 'teams' ? TEAMS.map((t) => ({ code: t.abbr, label: `${t.city} ${t.name}`, division: t.division as string })) : DIVISIONS.map((d) => ({ code: d, label: d, division: d as string }));
    return {
      key: `${kind}-${g.stamp ?? 'open'}`,
      kind, seq: seq[kind], state,
      startedAt: new Date(g.first_at).toISOString(), endedAt: g.archived_at ? new Date(g.archived_at).toISOString() : null,
      spots: items.map((it) => {
        const s = mine.find((x) => x.team === it.code);
        return { code: it.code, label: it.label, division: it.division, buyer: s?.buyer ?? null, how: s ? saleHow(s) : null, price: s?.price == null ? null : Number(s.price), hits: s?.hits ?? null };
      }),
    };
  });
  return { timeZone: NIGHT_TIME_ZONE, nights, night, breaks: breaks.reverse() };
}

