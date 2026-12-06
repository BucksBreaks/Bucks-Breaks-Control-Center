import type { Db } from './db.js';
import { boardTx, audit } from './db.js';
import { UserError } from './format.js';
import { parseHits, tally } from './hits.js';

/** Run log: a run of 50/100 boxes spans several breaks. Counts hits from the Divisionals tab plus singles (domes etc.). */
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

export async function updateSingle(db: Db, actor: string, id: number, p: { hit?: unknown; remove?: boolean }) {
  return boardTx(db, async (tx) => {
    const s = (await tx.query('select * from run_singles where id = $1 and not removed', [id])).rows[0];
    if (!s) throw new UserError('That hit was already removed. Refresh the page.');
    if (p.remove) await tx.query('update run_singles set removed = true where id = $1', [id]);
    else {
      const hit = String(p.hit ?? '').trim().slice(0, 200);
      if (!hit) throw new UserError('Type the hit.');
      await tx.query('update run_singles set hit = $2 where id = $1', [id, hit]);
    }
    await audit(tx, actor, p.remove ? 'run_single_remove' : 'run_single_edit', { id });
  });
}

async function runHits(db: Db, run: any) {
  const divs = (await db.query(
    `select id, team, buyer, hits from team_sales where board = 'divisions' and status in ('active','archived')
       and created_at >= $1 and ($2::timestamptz is null or created_at < $2) and coalesce(hits, '') <> '' order by id`,
    [run.started_at, run.ended_at])).rows;
  const singles = (await db.query('select id, buyer, hit, created_at from run_singles where run_id = $1 and not removed order by id', [run.id])).rows;
  const all = [...divs.flatMap((d) => parseHits(d.hits)), ...singles.flatMap((s) => parseHits(s.hit))];
  return { divs, singles, counts: tally(all) };
}

export async function getRunState(db: Db) {
  const active = (await db.query('select * from runs where ended_at is null')).rows[0] ?? null;
  const past = (await db.query('select * from runs where ended_at is not null order by id desc limit 10')).rows;
  const view = async (r: any) => ({ id: r.id, name: r.name, boxes: r.boxes, opened: r.boxes_opened, startedAt: r.started_at, endedAt: r.ended_at, ...(await runHits(db, r)) });
  return { active: active ? await view(active) : null, past: await Promise.all(past.map(async (r) => { const v = await view(r); return { ...v, divs: undefined, singles: undefined }; })) };
}
