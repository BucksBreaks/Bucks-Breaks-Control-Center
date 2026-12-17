import type { Db } from './db.js';
import { boardTx, audit } from './db.js';
import { UserError } from './format.js';
import { parseHits, tally, Hit } from './hits.js';
import { TEAMS, TEAM_BY_ABBR, matchTeam } from './teams.js';

/** Run log: a run of 50/100 boxes spans several breaks. Counts hits from the Teams and Divisionals tabs plus singles (domes etc.). */
export async function startRun(db: Db, actor: string, p: { name?: string; boxes: unknown }) {
  return boardTx(db, async (tx) => {
    const boxes = Number(p.boxes);
    if (!Number.isInteger(boxes) || boxes < 1 || boxes > 1000) throw new UserError('Enter how many boxes are in the run (like 50 or 100).');
    const name = String(p.name ?? '').trim().slice(0, 60) || `${boxes} box run`;
    await tx.query('update runs set ended_at = now() where ended_at is null');
    const r = await tx.query('insert into runs (name, boxes) values ($1,$2) returning id', [name, boxes]);
    await audit(tx, actor, 'run_start', { name, boxes });
    return { id: r.rows[0].id };
  });
}

export async function endRun(db: Db, actor: string) {
  return boardTx(db, async (tx) => {
    const r = await tx.query('update runs set ended_at = now() where ended_at is null returning id');
    if (!r.rows[0]) throw new UserError('No run is open.');
    await audit(tx, actor, 'run_end', { id: r.rows[0].id });
  });
}

export async function setBoxesOpened(db: Db, actor: string, p: { delta?: unknown; value?: unknown }) {
  return boardTx(db, async (tx) => {
    const run = (await tx.query('select * from runs where ended_at is null')).rows[0];
    if (!run) throw new UserError('Start a run first.');
    const v = p.value !== undefined && p.value !== null && p.value !== '' ? Number(p.value) : run.boxes_opened + Number(p.delta ?? 0);
    if (!Number.isInteger(v) || v < 0 || v > run.boxes) throw new UserError(`Boxes opened must be between 0 and ${run.boxes}.`);
    await tx.query('update runs set boxes_opened = $1 where id = $2', [v, run.id]);
    await audit(tx, actor, 'run_boxes', { id: run.id, opened: v });
  });
}

export async function addSingle(db: Db, actor: string, p: { hit: unknown; buyer?: unknown }) {
  return boardTx(db, async (tx) => {
    const run = (await tx.query('select id from runs where ended_at is null')).rows[0];
    if (!run) throw new UserError('Start a run first.');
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

export async function importRunPaste(db: Db, actor: string, text: string) {
  const rows = parseRunPaste(text);
  if (!rows.length) throw new UserError('Nothing to import. Copy the rows from your sheet (owner, team, hits) and paste them here.');
  if (rows.length > 1000) throw new UserError('That is more than 1000 hits. Paste a smaller part.');
  return boardTx(db, async (tx) => {
    const run = (await tx.query('select id from runs where ended_at is null')).rows[0];
    if (!run) throw new UserError('Start a run first.');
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
  // Every hit typed on the Teams and Divisionals tabs while the run is open, plus singles (domes) and imported rows.
  const divs = (await db.query(
    `select id, team, buyer, hits, board from team_sales where status in ('active','archived')
       and created_at >= $1 and ($2::timestamptz is null or created_at < $2) and coalesce(hits, '') <> '' order by id`,
    [run.started_at, run.ended_at])).rows;
  const singles = (await db.query('select id, buyer, hit, team, source, import_batch, remote_id, created_at from run_singles where run_id = $1 and not removed order by id', [run.id])).rows;
  const all = [...divs.flatMap((d) => parseHits(d.hits)), ...singles.flatMap((s) => parseHits(s.hit))];

  // Helmets per team: whose helmet each hit came out of.
  const perTeam = new Map<string, number>(TEAMS.map((t) => [t.abbr, 0]));
  const unassigned: { source: 'sale' | 'single'; id: number; index: number; text: string; raw: string; options: string[]; where: string }[] = [];
  // Every hit with the team it counted for (null = no team yet), for the run log's "By team" view.
  // options = the teams it most likely came from (a divisional's 4); any of the 32 can still be picked to fix a wrong team.
  const hitList: { team: string | null; source: 'sale' | 'single'; id: number; index: number; text: string; raw: string; buyer: string | null; kind: string; options: string[] }[] = [];
  const count = (h: Hit, ctx: string | null, options: string[], source: 'sale' | 'single', id: number, index: number, raw: string, where: string, buyer: string | null, kind: string) => {
    const team = (h.team && TEAM_BY_ABBR.has(h.team) ? h.team : null) ?? ctx;
    hitList.push({ team, source, id, index, text: h.text, raw, buyer, kind, options: options.length < TEAMS.length ? options : [] });
    if (team) perTeam.set(team, (perTeam.get(team) ?? 0) + 1);
    else unassigned.push({ source, id, index, text: h.text, raw, options, where });
  };
  for (const d of divs) {
    const hits = parseHits(d.hits);
    if (d.board === 'teams') { hits.forEach((h, i) => count(h, d.team, [], 'sale', d.id, i, d.hits, d.team, d.buyer, 'team break')); continue; }
    // Divisional spot: the helmet is one of the division's 4 teams; use the team named in the hit if there is one.
    const four = TEAMS.filter((t) => t.division === d.team).map((t) => t.abbr);
    hits.forEach((h, i) => { const m = matchTeam(h.text); count(h, m && four.includes(m.abbr) ? m.abbr : null, four, 'sale', d.id, i, d.hits, `${d.team} · ${d.buyer}`, d.buyer, `divisional (${d.team})`); });
  }
  for (const s of singles) {
    if (s.remote_id && s.source === 'divisional') {
      // Whatnot VIP spot: the helmet is one of that division's 4 teams, like a divisional sale here.
      const division = String(s.team ?? '').replace(/\s*\(.*\)$/, '');
      const four = TEAMS.filter((t) => t.division === division).map((t) => t.abbr);
      parseHits(s.hit).forEach((h, i) => { const m = matchTeam(h.text); count(h, m && four.includes(m.abbr) ? m.abbr : null, four.length ? four : TEAMS.map((t) => t.abbr), 'single', s.id, i, s.hit, `${s.team} · ${s.buyer ?? ''}`, s.buyer, singleKind(s)); });
      continue;
    }
    const label = String(s.team ?? '').replace(/\s*\(.*\)$/, '');
    const ctx = label ? matchTeam(label)?.abbr ?? null : null;
    parseHits(s.hit).forEach((h, i) => count(h, ctx ?? matchTeam(h.text)?.abbr ?? null, TEAMS.map((t) => t.abbr), 'single', s.id, i, s.hit, s.team ?? 'Single', s.buyer, singleKind(s)));
  }
  const teamCounts = TEAMS.map((t) => ({ abbr: t.abbr, name: t.name, count: perTeam.get(t.abbr) ?? 0 }));
  return { divs, singles, counts: tally(all), teamCounts, unassigned, hitList };
}

export async function getRunState(db: Db) {
  const active = (await db.query('select * from runs where ended_at is null')).rows[0] ?? null;
  const past = (await db.query('select * from runs where ended_at is not null order by id desc limit 10')).rows;
  const view = async (r: any) => ({ id: r.id, name: r.name, boxes: r.boxes, opened: r.boxes_opened, startedAt: r.started_at, endedAt: r.ended_at, ...(await runHits(db, r)) });
  return { active: active ? await view(active) : null, past: await Promise.all(past.map(async (r) => { const v = await view(r); return { ...v, divs: undefined, singles: undefined, unassigned: undefined, hitList: undefined }; })) };
}

function singleKind(s: any) {
  if (s.remote_id) return s.source === 'divisional' ? 'Whatnot VIP' : 'Whatnot dome';
  return s.source === 'divisional' ? 'divisional · pasted' : s.source === 'single' ? 'single' : 'team break · pasted';
}

/** One hit sent in by the Whatnot Control Center. */
export interface RemoteHit { remoteId: string; source: 'vip' | 'dome'; division: string | null; buyer: string | null; hit: string; removed: boolean; version: number }

function cleanRemote(x: any): RemoteHit | null {
  const remoteId = String(x?.remoteId ?? '');
  if (!/^whatnot-\d{1,12}$/.test(remoteId)) return null;
  if (x.source !== 'vip' && x.source !== 'dome') return null;
  const version = Number(x.version);
  if (!Number.isInteger(version) || version < 0) return null;
  const division = x.division ? String(x.division).slice(0, 40) : null;
  if (x.source === 'vip' && (!division || !TEAMS.some((t) => t.division === division))) return null;
  return { remoteId, source: x.source, division, buyer: x.buyer ? String(x.buyer).trim().slice(0, 80) : null, hit: String(x.hit ?? '').trim().slice(0, 500), removed: !!x.removed, version };
}

/**
 * Hits from the Whatnot Control Center go into the open run (shared run log).
 * Idempotent per remoteId: a re-send or an older version changes nothing; an edit updates the row; removed hides it.
 * New hits need an open run; edits to hits already received apply even after the run ended.
 */
export async function importRemoteHits(db: Db, items: unknown) {
  if (!Array.isArray(items) || items.length > 200) throw new UserError('Send a list of up to 200 hits.');
  const clean = items.map(cleanRemote);
  if (clean.some((c) => !c)) throw new UserError('Some hits were not in the expected format.');
  return boardTx(db, async (tx) => {
    const run = (await tx.query('select id from runs where ended_at is null')).rows[0] ?? null;
    const accepted: string[] = [];
    for (const h of clean as RemoteHit[]) {
      const cur = (await tx.query('select id, remote_version from run_singles where remote_id = $1 for update', [h.remoteId])).rows[0];
      const source = h.source === 'vip' ? 'divisional' : 'single';
      const team = h.source === 'vip' ? `${h.division} (Whatnot)` : null;
      const removed = h.removed || !h.hit;
      if (cur) {
        if (h.version > (cur.remote_version ?? -1)) {
          await tx.query('update run_singles set buyer = $2, hit = $3, team = $4, source = $5, removed = $6, remote_version = $7 where id = $1',
            [cur.id, h.buyer, h.hit || '-', team, source, removed, h.version]);
        }
      } else if (removed) {
        // Never got here and is already gone: nothing to add.
      } else {
        if (!run) throw new UserError('No run is open in the TikTok Control Center. Start a run there and the Whatnot hits will follow.', 409);
        await tx.query('insert into run_singles (run_id, buyer, hit, team, source, remote_id, remote_version) values ($1,$2,$3,$4,$5,$6,$7)',
          [run.id, h.buyer, h.hit, team, source, h.remoteId, h.version]);
      }
      accepted.push(h.remoteId);
    }
    if (accepted.length) await audit(tx, 'whatnot', 'run_remote_hits', { count: accepted.length });
    return { accepted };
  });
}

/** What the Whatnot Control Center shows about the shared run: name, boxes, hit counts. */
export async function runSummary(db: Db) {
  const active = (await db.query('select * from runs where ended_at is null')).rows[0] ?? null;
  if (!active) return { active: null };
  const h = await runHits(db, active);
  return { active: { name: active.name, boxes: active.boxes, opened: active.boxes_opened, counts: h.counts } };
}
