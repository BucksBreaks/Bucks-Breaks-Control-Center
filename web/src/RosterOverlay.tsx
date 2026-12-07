import { useCallback, useEffect, useState } from 'react';
import { api, subscribe } from './api';

// "Who has what" for the stream (Bailey, 7 Dec): every team (or division) and its owner, on one screen,
// shown right before ripping so viewers can screenshot it. The page stays in LIVE Studio as a Link source and
// is see-through until "Show on stream" is pressed on the Teams or Divisionals tab.
//   ?show=teams | ?show=divisions  always show (for a test or a scene of its own)

const SIDES = ['AFC', 'NFC'];

export function RosterOverlay({ token }: { token: string }) {
  const force = new URLSearchParams(location.search).get('show');
  const [s, setS] = useState<any>(null);
  const load = useCallback(() => { api(`/api/display/${token}/state`).then(setS).catch(() => {}); }, [token]);
  useEffect(() => { load(); return subscribe(`/api/display/${token}/events`, load); }, [load, token]);
  useEffect(() => {
    document.documentElement.classList.add('overlay-page');
    return () => document.documentElement.classList.remove('overlay-page');
  }, []);
  if (!s) return null;
  let roster = s.roster;
  if (!roster && (force === 'teams' || force === 'divisions')) roster = s.rosterPreview?.[force] ?? null;
  if (!roster) return null;
  const teams = roster.board === 'teams';
  const taken = roster.items.filter((i: any) => i.buyer).length;
  return (
    <div className="ro-wrap">
      <div className="ro-panel">
        <div className="ro-head">
          <img src="/logo.jpg" alt="" />
          <div>
            <div className="ro-title">WHO HAS WHAT</div>
            <div className="ro-sub">{roster.title ?? (teams ? 'Pick your team break' : 'Divisional break')} · {taken}/{roster.items.length} taken</div>
          </div>
        </div>
        <div className={`ro-cols ${teams ? 'teams' : 'divs'}`}>
          {SIDES.map((side) => (
            <div key={side} className="ro-col">
              {teams
                ? ['East', 'North', 'South', 'West'].map((d) => `${side} ${d}`).map((div) => (
                  <div key={div} className="ro-div">
                    <div className="ro-divh">{div.toUpperCase()}</div>
                    {roster.items.filter((i: any) => i.group === div).map((i: any) => (
                      <div key={i.name} className={`ro-row ${i.buyer ? '' : 'open'}`}>
                        <span className={`ro-team ${i.suppy ? 'suppy' : ''}`}>{i.name.toUpperCase()}</span>
                        <span className={`ro-who ${(i.buyer ?? '').length > 12 ? 'long' : ''}`}>{i.buyer ?? 'OPEN'}</span>
                      </div>
                    ))}
                  </div>
                ))
                : (
                  <div className="ro-div">
                    <div className="ro-divh">{side}</div>
                    {roster.items.filter((i: any) => i.group === side).map((i: any) => (
                      <div key={i.name} className={`ro-row big ${i.buyer ? '' : 'open'}`}>
                        <span className={`ro-team ${i.suppy ? 'suppy' : ''}`}>{i.name.toUpperCase()}<small>{i.teams.join(' · ')}</small></span>
                        <span className={`ro-who ${(i.buyer ?? '').length > 12 ? 'long' : ''}`}>{i.buyer ?? 'OPEN'}</span>
                      </div>
                    ))}
                  </div>
                )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
