import { useState } from 'react';
import { Hit, HitColor, COLORS, colorClass, toggleColor } from '../../src/hits';
import { TEAMS, TEAM_BY_ABBR } from '../../src/teams';

const LABEL: Record<HitColor, string> = { paint: 'Purple', multi: 'Red', chaser: 'Blue' };

/** The team a hit counts for in the run log, and the teams it most likely came from (a divisional's 4). */
export interface HitTeam { current: string | null; suggested: string[] }
/** Open case runs, and the run of the spot the hits were typed on (a hit with no run tag counts there). */
export interface HitRuns { open: { id: number; name: string }[]; base: number | null }

/**
 * A hit as a chip. Tap it to open Purple / Red / Blue switches; any mix can be on (e.g. a custom SF on purple and blue paper).
 * When teams are given (run log), the same popup has a team picker to fix a hit logged under the wrong team,
 * and "fix name" to correct a typo in the player's name.
 */
export function HitChips({ hits, save, teams, runs }: { hits: Hit[]; save: (hits: Hit[]) => void; teams?: (HitTeam | undefined)[]; runs?: HitRuns | (HitRuns | undefined)[] }) {
  const runsOf = (j: number) => (Array.isArray(runs) ? runs[j] : runs);
  // Split break: the helmet came from the other run's box. Picking the spot's own run takes the tag off.
  const setRun = (j: number, id: number) => save(hits.map((h, i) => (i === j ? { ...h, run: id === runsOf(j)?.base ? undefined : id } : h)));
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [editText, setEditText] = useState<string | null>(null);
  const setTeam = (j: number, abbr: string) => save(hits.map((h, i) => (i === j ? { ...h, team: abbr || undefined } : h)));
  // Commas split hits, so they can't be part of one hit's name.
  const clean = (v: string) => v.replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  const rename = (j: number) => {
    const text = clean(editText ?? '');
    if (text && text !== hits[j].text) save(hits.map((h, i) => (i === j ? { ...h, text } : h)));
    setEditText(null);
  };
  const toggle = (j: number) => { setOpenIdx(openIdx === j ? null : j); setEditText(null); };
  return (
    <>
      {hits.map((h, j) => {
        const t = teams?.[j];
        return (
          <span key={j} className="chipwrap">
            <button className={`hitchip ${colorClass(h)}${openIdx === j ? ' sel' : ''}`} onClick={() => toggle(j)}>{h.text}{h.run && h.run !== runsOf(j)?.base && <span className="runtag"> · {runsOf(j)?.open.find((x) => x.id === h.run)?.name ?? 'other run'}</span>}</button>
            {openIdx === j && (
              <span className="chipcolors">
                {COLORS.map((c) => (
                  <button key={c} className={`cbtn cb-${c}${h[c] ? ' on' : ''}`} aria-pressed={h[c]} onClick={() => save(toggleColor(hits, j, c))}>{h[c] ? '✓ ' : ''}{LABEL[c]}</button>
                ))}
                {(() => { const r = runsOf(j); return r && (r.open.length > 1 || h.run) ? <RunPick h={h} r={r} onPick={(id) => setRun(j, id)} /> : null; })()}
                {t && <TeamPick h={h} t={t} onPick={(abbr) => setTeam(j, abbr)} />}
                {t && (editText === null
                  ? <button className="link" onClick={() => setEditText(h.text)}>fix name</button>
                  : <span className="chipname">
                      <input aria-label="Hit name" autoFocus value={editText} onChange={(e) => setEditText(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') rename(j); if (e.key === 'Escape') setEditText(null); }} />
                      <button onClick={() => rename(j)} disabled={!clean(editText)}>Save</button>
                    </span>)}
                <button className="link" onClick={() => toggle(j)}>done</button>
              </span>
            )}
          </span>
        );
      })}
    </>
  );
}

/** Which team's helmet the hit came out of. Picking one tags the hit (@DEN); "automatic" goes back to the team it was logged under. */
function TeamPick({ h, t, onPick }: { h: Hit; t: HitTeam; onPick: (abbr: string) => void }) {
  const name = (a: string) => TEAM_BY_ABBR.get(a)?.name ?? a;
  const rest = TEAMS.filter((x) => !t.suggested.includes(x.abbr)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <label className="chipteam">Team{' '}
      <select aria-label="Team" value={t.current ?? ''} onChange={(e) => e.target.value !== (t.current ?? '') && onPick(e.target.value === '*auto' ? '' : e.target.value)}>
        {!t.current && <option value="">which team?</option>}
        {t.suggested.length > 0 && <optgroup label="This division">{t.suggested.map((a) => <option key={a} value={a}>{name(a)}</option>)}</optgroup>}
        <optgroup label={t.suggested.length ? 'Other teams' : 'Teams'}>{rest.map((x) => <option key={x.abbr} value={x.abbr}>{x.name}</option>)}</optgroup>
        {h.team && <option value="*auto">automatic (undo my pick)</option>}
      </select>
    </label>
  );
}

/** Which case run the helmet came from (split break: boxes from two runs in one break). */
function RunPick({ h, r, onPick }: { h: Hit; r: HitRuns; onPick: (id: number) => void }) {
  const cur = h.run ?? r.base;
  const known = r.open.some((x) => x.id === cur);
  return (
    <label className="chipteam">Run{' '}
      <select aria-label="Run" value={cur ?? ''} onChange={(e) => e.target.value && Number(e.target.value) !== cur && onPick(Number(e.target.value))}>
        {!known && <option value={cur ?? ''}>{cur ? 'ended run' : 'no run'}</option>}
        {r.open.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
    </label>
  );
}
