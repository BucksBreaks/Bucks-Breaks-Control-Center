import { useState } from 'react';
import { Hit, HitColor, COLORS, colorClass, toggleColor } from '../../src/hits';
import { TEAMS, TEAM_BY_ABBR } from '../../src/teams';

const LABEL: Record<HitColor, string> = { paint: 'Purple', multi: 'Red', chaser: 'Blue' };

/** The team a hit counts for in the run log, and the teams it most likely came from (a divisional's 4). */
export interface HitTeam { current: string | null; suggested: string[] }

/**
 * A hit as a chip. Tap it to open Purple / Red / Blue switches; any mix can be on (e.g. a custom SF on purple and blue paper).
 * When teams are given (run log), the same popup has a team picker to fix a hit logged under the wrong team,
 * and "fix name" to correct a typo in the player's name.
 */
export function HitChips({ hits, save, teams }: { hits: Hit[]; save: (hits: Hit[]) => void; teams?: (HitTeam | undefined)[] }) {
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
            <button className={`hitchip ${colorClass(h)}${openIdx === j ? ' sel' : ''}`} onClick={() => toggle(j)}>{h.text}</button>
            {openIdx === j && (
              <span className="chipcolors">
                {COLORS.map((c) => (
                  <button key={c} className={`cbtn cb-${c}${h[c] ? ' on' : ''}`} aria-pressed={h[c]} onClick={() => save(toggleColor(hits, j, c))}>{h[c] ? '✓ ' : ''}{LABEL[c]}</button>
                ))}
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
