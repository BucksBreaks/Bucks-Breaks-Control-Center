import type { Db } from './db.js';
import type { Tx } from './db.js';
import { boardTx, audit } from './db.js';
import { UserError } from './format.js';
import { parseHits, tally, Hit } from './hits.js';
import { TEAMS, TEAM_BY_ABBR, matchTeam } from './teams.js';

/** Run log: a run of 50/100 boxes spans several breaks. Counts hits from the Teams and Divisionals tabs plus singles (domes etc.).
 *  More than one run can be open at once (e.g. Shield Stars 100 box and Splash 50 box): each spot belongs to one run. */
export async function startRun(db: Db, actor: string, p: { name?: string; boxes: unknown }) {
  return boardTx(db, async (tx) => {
    const boxes = Number(p.boxes);
    if (!Number.isInteger(boxes) || boxes < 1 || boxes > 1000) throw new UserError('Enter how many boxes are in the run (like 12, 50 or 100).');
    const open = (await tx.query('select id, name from runs where ended_at is null order by id')).rows;
    const typed = String(p.name ?? '').trim().slice(0, 60);
    if (open.length && !typed) throw new UserError('Give this run a name (like Splash) so you can tell it apart from the run that is already open.');
    if (open.length >= 4) throw new UserError('Four runs are already open. End one first.');
    const name = typed || `${boxes} box run`;
    if (open.some((r) => r.name.trim().toLowerCase() === name.toLowerCase())) throw new UserError(`A run called "${name}" is already open.`);
    const r = await tx.query('insert into runs (name, boxes) values ($1,$2) returning id', [name, boxes]);
    const id = r.rows[0].id as number;
    // A tab with no run yet (or whose run has ended) takes the new run, so with one run open nothing needs picking.
    await tx.query(`update board set teams_run_id = coalesce((select id from runs where id = teams_run_id and ended_at is null), $1),
                                     divisions_run_id = coalesce((select id from runs where id = divisions_run_id and ended_at is null), $1) where id = 1`, [id]);
    await audit(tx, actor, 'run_start', { id, name, boxes });
    return { id };
  });
}

/** The open run to act on: the one named, or the only one open. */
async function openRun(tx: Tx, runId: unknown) {
  const open = (await tx.query('select * from runs where ended_at is null order by id')).rows;
  if (!open.length) throw new UserError('Start a run first.');
  if (runId === undefined || runId === null || runId === '') {
    if (open.length > 1) throw new UserError('More than one run is open. Pick the run first.');
    return open[0];
  }
  const run = open.find((r) => r.id === Number(runId));
  if (!run) throw new UserError('That run has ended or was not found. Refresh the page.');
  return run;
}

/**
 * Boxes opened in a run: one per hit logged, plus the correction made with +1 / -1 (a box without a hit, or a box with two).
 * Kept between 0 and the run's size, so logging a hit is never refused because of the box count.
 */
export const boxesOpened = (run: { boxes: number; boxes_adjust: number }, hits: number) => Math.max(0, Math.min(run.boxes, hits + run.boxes_adjust));

/** Hits logged per run (same rule as runHits: a hit tagged ~R7 counts in run 7, otherwise in the run it was typed on). */
async function hitCounts(db: Db | Tx, runIds: number[]) {
  const n = new Map<number, number>(runIds.map((id) => [id, 0]));
  if (!runIds.length) return n;
  const rows = (await db.query(
    `select run_id, hits from team_sales where status in ('active','archived') and coalesce(hits, '') <> '' and (run_id = any($1::int[]) or hits ilike '%~R%')
     union all
     select run_id, hit from run_singles where not removed and (run_id = any($1::int[]) or hit ilike '%~R%')`, [runIds])).rows;
  for (const r of rows) for (const h of parseHits(r.hits)) {
    const id = h.run ?? r.run_id;
    if (n.has(id)) n.set(id, n.get(id)! + 1);
  }
  return n;
}

export async function endRun(db: Db, actor: string, runId?: unknown) {
  return boardTx(db, async (tx) => {
    const open = (await tx.query('select id from runs where ended_at is null')).rows;
    if (!open.length) throw new UserError('No run is open.');
    const run = await openRun(tx, runId);
    await tx.query('update runs set ended_at = now() where id = $1', [run.id]);
    // Tabs that were on this run move to the run still open, if there is exactly one; otherwise they wait for a pick.
    const left = open.filter((r) => r.id !== run.id);
    const next = left.length === 1 ? left[0].id : null;
    await tx.query('update board set teams_run_id = $2 where id = 1 and teams_run_id = $1', [run.id, next]);
    await tx.query('update board set divisions_run_id = $2 where id = 1 and divisions_run_id = $1', [run.id, next]);
    await audit(tx, actor, 'run_end', { id: run.id });
  });
}

/** What the run's Discord post counts: every color ('full') or Purple and SF only, other hits white ('purple_sf'). */
export async function setDiscordStyle(db: Db, actor: string, runId: unknown, style: unknown) {
  const s = style === 'purple_sf' ? 'purple_sf' : 'full';
  return boardTx(db, async (tx) => {
    const r = await tx.query('update runs set discord_style = $2 where id = $1 returning id', [Number(runId), s]);
    if (!r.rows[0]) throw new UserError('That run was not found. Refresh the page.');
    await audit(tx, actor, 'run_discord_style', { id: Number(runId), style: s });
  });
}

/** Change how many boxes an open run has (e.g. a 12 box product started as 50). Its hits and box count stay. */
export async function setRunBoxes(db: Db, actor: string, runId: unknown, boxesIn: unknown) {
  return boardTx(db, async (tx) => {
    const run = await openRun(tx, runId);
    const boxes = Number(boxesIn);
    if (!Number.isInteger(boxes) || boxes < 1 || boxes > 1000) throw new UserError('Enter how many boxes are in the run (like 12, 50 or 100).');
    const opened = boxesOpened(run, (await hitCounts(tx, [run.id])).get(run.id)!);
    if (boxes < opened) throw new UserError(`${run.name} already has ${opened} boxes opened, so it can't be a ${boxes} box run.`);
    await tx.query('update runs set boxes = $2 where id = $1', [run.id, boxes]);
    await audit(tx, actor, 'run_size', { id: run.id, from: run.boxes, to: boxes });
  });
}

export async function renameRun(db: Db, actor: string, runId: unknown, nameIn: unknown) {
  return boardTx(db, async (tx) => {
    const run = (await tx.query('select * from runs where id = $1', [Number(runId)])).rows[0];
    if (!run) throw new UserError('That run was not found. Refresh the page.');
    const name = String(nameIn ?? '').trim().slice(0, 60);
    if (!name) throw new UserError('Type a name for the run.');
    await tx.query('update runs set name = $2 where id = $1', [run.id, name]);
    await audit(tx, actor, 'run_rename', { id: run.id, from: run.name, to: name });
  });
}

/**
 * Which run a break on the Teams or Divisionals tab is from. which = 'current' (the break on the board now; new spots
 * get this run too) or 'last' (the last break, still on the tab). Every spot in that break moves to the run.
 */
export async function setBreakRun(db: Db, actor: string, p: { kind?: unknown; runId: unknown; which?: unknown }) {
  const kind = p.kind === 'divisions' ? 'divisions' : 'teams';
  const last = p.which === 'last';
  return boardTx(db, async (tx) => {
    const run = (await tx.query('select * from runs where id = $1', [Number(p.runId)])).rows[0];
    if (!run) throw new UserError('That run was not found. Refresh the page.');
    if (!last && run.ended_at) throw new UserError(`${run.name} has ended. Pick a run that is open.`);
    if (!last) await tx.query(`update board set ${kind === 'teams' ? 'teams_run_id' : 'divisions_run_id'} = $1 where id = 1`, [run.id]);
    const r = await tx.query(
      last ? `update team_sales set run_id = $1 where board = $2 and status = 'archived' and not last_break_done returning id`
           : `update team_sales set run_id = $1 where board = $2 and status = 'active' returning id`, [run.id, kind]);
    await audit(tx, actor, 'break_run', { kind, which: last ? 'last' : 'current', runId: run.id, spots: r.rowCount });
  });
}

/** Correct the count by hand. The difference from the hits logged is kept, so later hits keep adding to it. */
export async function setBoxesOpened(db: Db, actor: string, p: { delta?: unknown; value?: unknown; runId?: unknown }) {
  return boardTx(db, async (tx) => {
    const run = await openRun(tx, p.runId);
    const hits = (await hitCounts(tx, [run.id])).get(run.id)!;
    const v = p.value !== undefined && p.value !== null && p.value !== '' ? Number(p.value) : boxesOpened(run, hits) + Number(p.delta ?? 0);
    if (!Number.isInteger(v) || v < 0 || v > run.boxes) throw new UserError(`Boxes opened must be between 0 and ${run.boxes}.`);
    await tx.query('update runs set boxes_adjust = $1 where id = $2', [v - hits, run.id]);
    await audit(tx, actor, 'run_boxes', { id: run.id, opened: v });
  });
}

export async function addSingle(db: Db, actor: string, p: { hit: unknown; buyer?: unknown; runId?: unknown }) {
  return boardTx(db, async (tx) => {
    const run = await openRun(tx, p.runId);
    const hit = String(p.hit ?? '').trim().slice(0, 200);
    if (!hit) throw new UserError('Type the hit.');
    const buyer = String(p.buyer ?? '').trim().slice(0, 60) || null;
    await tx.query('insert into run_singles (run_id, buyer, hit) values ($1,$2,$3)', [run.id, buyer, hit]);
    await audit(tx, actor, 'run_single', { runId: run.id, hit });
  });
}

export async function updateSingle(db: Db, actor: string, id: number, p: { hit?: unknown; buyer?: unknown; remove?: boolean }) {
  return boardTx(db, async (tx) => {
    const s = (await tx.query('select * from run_singles where id = $1 and not removed', [id])).rows[0];
    if (!s) throw new UserError('That hit was already removed. Refresh the page.');
    if (p.remove) {
      await tx.query('update run_singles set removed = true where id = $1', [id]);
      await audit(tx, actor, 'run_single_remove', { id });
    } else if (p.buyer !== undefined) {
      // Fill in or fix who got it (e.g. pasted rows that had no owner). The old name is kept in the audit log.
      const buyer = String(p.buyer ?? '').trim().slice(0, 80) || null;
      await tx.query('update run_singles set buyer = $2 where id = $1', [id, buyer]);
      await audit(tx, actor, 'run_single_owner', { id, from: s.buyer, to: buyer });
    } else {
      const hit = String(p.hit ?? '').trim().slice(0, 200);
      if (!hit) throw new UserError('Type the hit.');
      await tx.query('update run_singles set hit = $2 where id = $1', [id, hit]);
      await audit(tx, actor, 'run_single_edit', { id });
    }
  });
}

/**
 * Paste rows copied from Bailey's spreadsheet: OWNER <tab> TEAM <tab> HIT [<tab> HIT…] [<tab> DIVISIONAL <tab> AN].
 * A blank owner means "same owner as the row above" (reset by an empty line). Every hit cell becomes one logged hit.
 */
export function parseRunPaste(text: string) {
  const out: { buyer: string | null; team: string | null; hit: string; source: 'team' | 'divisional' }[] = [];
  let owner: string | null = null;
  for (const line of String(text ?? '').replace(/\r/g, '').split('\n')) {
    if (!line.trim()) { owner = null; continue; }
    const cells = line.split('\t').map((c) => c.trim());
    if (cells[0]) owner = cells[0];
    const team = cells[1] || null;
    const di = cells.findIndex((c, i) => i >= 2 && /^divisional$/i.test(c));
    const hitCells = cells.slice(2, di >= 0 ? di : undefined).filter(Boolean);
    const div = di >= 0 ? cells[di + 1] || '' : '';
    for (const h of hitCells) out.push({ buyer: owner, team: team ? (div ? `${team} (${div})` : team) : null, hit: h.replace(/\s+/g, ' ').slice(0, 200), source: di >= 0 ? 'divisional' : 'team' });
  }
  return out;
}

export async function importRunPaste(db: Db, actor: string, text: string, runId?: unknown) {
  const rows = parseRunPaste(text);
  if (!rows.length) throw new UserError('Nothing to import. Copy the rows from your sheet (owner, team, hits) and paste them here.');
  if (rows.length > 1000) throw new UserError('That is more than 1000 hits. Paste a smaller part.');
  return boardTx(db, async (tx) => {
    const run = await openRun(tx, runId);
    const batch = new Date().toISOString();
    for (const r of rows) {
      await tx.query('insert into run_singles (run_id, buyer, hit, team, source, import_batch) values ($1,$2,$3,$4,$5,$6)', [run.id, r.buyer, r.hit, r.team, r.source, batch]);
    }
    await audit(tx, actor, 'run_import', { runId: run.id, hits: rows.length });
    return { imported: rows.length, batch };
  });
}

export async function undoImport(db: Db, actor: string, batch: string) {
  return boardTx(db, async (tx) => {
    const r = await tx.query('update run_singles set removed = true where import_batch = $1 and not removed returning id', [String(batch)]);
    await audit(tx, actor, 'run_import_undo', { batch, removed: r.rowCount });
    return { removed: r.rowCount };
  });
}

export async function runHits(db: Db, run: any) {
  // Every hit typed on the Teams and Divisionals tabs for spots in this run, plus singles (domes) and imported rows.
  // A hit tagged with another run (~R7, a split break) counts there instead; hits tagged with this run come in from other runs' spots.
  const tag = `%~R${run.id}%`;
  const mine = (h: Hit, rowRun: number | null) => (h.run ?? rowRun) === run.id;
  const divs = (await db.query(
    `select id, team, buyer, hits, board, run_id from team_sales where status in ('active','archived')
       and (run_id = $1 or hits ilike $2) and coalesce(hits, '') <> '' order by id`, [run.id, tag])).rows
    .filter((d) => parseHits(d.hits).some((h) => mine(h, d.run_id)));
  const singles = (await db.query('select id, run_id, buyer, hit, team, source, import_batch, created_at from run_singles where (run_id = $1 or hit ilike $2) and not removed order by id', [run.id, tag])).rows
    .filter((s) => parseHits(s.hit).some((h) => mine(h, s.run_id)));
  const all = [...divs.flatMap((d) => parseHits(d.hits).filter((h) => mine(h, d.run_id))), ...singles.flatMap((s) => parseHits(s.hit).filter((h) => mine(h, s.run_id)))];

  // Helmets per team: whose helmet each hit came out of.
  const perTeam = new Map<string, number>(TEAMS.map((t) => [t.abbr, 0]));
  const unassigned: { source: 'sale' | 'single'; id: number; index: number; text: string; raw: string; options: string[]; where: string }[] = [];
  // Every hit with the team it counted for (null = no team yet), for the run log's "By team" view.
  // options = the teams it most likely came from (a divisional's 4); any of the 32 can still be picked to fix a wrong team.
  // baseRun = the run of the spot (or single) the hit was typed on; a hit without a run tag counts there.
  const hitList: { team: string | null; source: 'sale' | 'single'; id: number; index: number; text: string; raw: string; buyer: string | null; kind: string; options: string[]; baseRun: number | null }[] = [];
  let baseRun: number | null = null;
  const count = (h: Hit, ctx: string | null, options: string[], source: 'sale' | 'single', id: number, index: number, raw: string, where: string, buyer: string | null, kind: string) => {
    if (!mine(h, baseRun)) return;
    const team = (h.team && TEAM_BY_ABBR.has(h.team) ? h.team : null) ?? ctx;
    hitList.push({ team, source, id, index, text: h.text, raw, buyer, kind, options: options.length < TEAMS.length ? options : [], baseRun });
    if (team) perTeam.set(team, (perTeam.get(team) ?? 0) + 1);
    else unassigned.push({ source, id, index, text: h.text, raw, options, where });
  };
  for (const d of divs) {
    baseRun = d.run_id;
    const hits = parseHits(d.hits);
    if (d.board === 'teams') { hits.forEach((h, i) => count(h, d.team, [], 'sale', d.id, i, d.hits, d.team, d.buyer, 'team break')); continue; }
    // Divisional spot: the helmet is one of the division's 4 teams; use the team named in the hit if there is one.
    const four = TEAMS.filter((t) => t.division === d.team).map((t) => t.abbr);
    hits.forEach((h, i) => { const m = matchTeam(h.text); count(h, m && four.includes(m.abbr) ? m.abbr : null, four, 'sale', d.id, i, d.hits, `${d.team} · ${d.buyer}`, d.buyer, `divisional (${d.team})`); });
  }
  for (const s of singles) {
    baseRun = s.run_id;
    const label = String(s.team ?? '').replace(/\s*\(.*\)$/, '');
    const ctx = label ? matchTeam(label)?.abbr ?? null : null;
    parseHits(s.hit).forEach((h, i) => count(h, ctx ?? matchTeam(h.text)?.abbr ?? null, TEAMS.map((t) => t.abbr), 'single', s.id, i, s.hit, s.team ?? 'Single', s.buyer, s.source === 'divisional' ? 'divisional · pasted' : s.source === 'single' ? 'single' : 'team break · pasted'));
  }
  const teamCounts = TEAMS.map((t) => ({ abbr: t.abbr, name: t.name, count: perTeam.get(t.abbr) ?? 0 }));
  return { divs, singles, counts: tally(all), teamCounts, unassigned, hitList };
}

async function runView(db: Db, r: any) {
  const h = await runHits(db, r);
  return { id: r.id, name: r.name, discordStyle: r.discord_style ?? 'full', boxes: r.boxes, opened: boxesOpened(r, h.counts.hits), startedAt: r.started_at, endedAt: r.ended_at, ...h };
}

/** One run with every hit, open or ended. Past runs load this when clicked, so the regular screen refresh stays small. */
export async function getRun(db: Db, runId: unknown) {
  const n = Number(runId);
  const r = Number.isSafeInteger(n) && n > 0 && n < 2 ** 31 ? (await db.query('select * from runs where id = $1', [n])).rows[0] : null;
  if (!r) throw new UserError('That run was not found. Refresh the page.');
  return runView(db, r);
}

export async function getRunState(db: Db) {
  const openRows = (await db.query('select * from runs where ended_at is null order by id')).rows;
  const past = (await db.query('select * from runs where ended_at is not null order by id desc limit 10')).rows;
  const view = (r: any) => runView(db, r);
  // One run at a time: in parallel, a dozen runs took every database connection at once on each screen refresh,
  // so a pluck or a TikTok order tapped at that moment had to wait in line behind them.
  const open: Awaited<ReturnType<typeof view>>[] = [];
  for (const r of openRows) open.push(await view(r));
  const pastViews: any[] = [];
  for (const r of past) { const v = await view(r); pastViews.push({ ...v, divs: undefined, singles: undefined, unassigned: undefined, hitList: undefined }); }
  // active = the first open run (kept for screens that show one run).
  return { open, active: open[0] ?? null, past: pastViews };
}

/** Open runs and the run each tab's breaks are from, for the Teams and Divisionals tabs. */
export async function breakRuns(db: Db | Tx) {
  const open = (await db.query('select id, name, boxes, boxes_adjust from runs where ended_at is null order by id')).rows;
  const hits = await hitCounts(db, open.map((r) => r.id));
  const b = (await db.query('select teams_run_id, divisions_run_id from board where id = 1')).rows[0];
  const lastOf = async (kind: string) => (await db.query(
    `select r.id, r.name from team_sales s join runs r on r.id = s.run_id where s.board = $1 and s.status = 'archived' and not s.last_break_done
     group by r.id, r.name order by count(*) desc limit 1`, [kind])).rows[0] ?? null;
  const byId = (id: number | null) => { const r = open.find((x) => x.id === id); return r ? { id: r.id, name: r.name } : null; };
  return {
    open: open.map((r) => ({ id: r.id, name: r.name, boxes: r.boxes, opened: boxesOpened(r, hits.get(r.id)!) })),
    teams: byId(b.teams_run_id), divisions: byId(b.divisions_run_id),
    lastTeams: await lastOf('teams'), lastDivisions: await lastOf('divisions'),
  };
}
