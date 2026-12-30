import { useCallback, useEffect, useState } from 'react';
import { api, subscribe } from './api';
import { MoveUpFlash } from './MoveUpFlash';

// The stream's team buy alerts (bucksbreaksoverlay team-alerts.html), shown on the breaker screen too (Bailey, 29 Dec).
// Same page as the stream, so the same animation and buyer name; muted because the breaker screen is near the stream mic.
export const TEAM_ALERTS_URL = 'https://bucksbreaks.github.io/bucksbreaksoverlay/team-alerts.html?mute=1';

/** Read-only screen for the breaker (and optionally viewers). Works as an OBS browser source. */
export function Display({ token }: { token: string }) {
  const params = new URLSearchParams(location.search);
  const only = params.get('level');
  const showNext = params.get('next') !== '0';
  const [s, setS] = useState<any>(null);
  const [offline, setOffline] = useState(false);
  const load = useCallback(() =>
    api(`/api/display/${token}/state`).then((x) => { setS(x); setOffline(false); }).catch(() => setOffline(true)), [token]);
  useEffect(() => { load(); return subscribe(`/api/display/${token}/events`, load); }, [load, token]);
  if (!s) return <div className="display"><p className="muted">{offline ? 'Connecting…' : 'Loading…'}</p></div>;
  const levels = s.levels.filter((l: any) => !only || l.level === only);
  return (
    <div className={`display ${only ? 'single' : ''}`}>
      {params.get('logo') !== '0' && <img className="dlogo" src="/logo.png" alt="Bucks Breaks Rips" />}
      {offline && <div className="offline">Reconnecting…</div>}
      {params.get('flash') !== '0' && <MoveUpFlash moves={s.moveUps} />}
      {params.get('alerts') !== '0' && <iframe className="d-alerts" src={TEAM_ALERTS_URL} title="Team buy alerts" tabIndex={-1} aria-hidden="true" />}
      {levels.map((l: any) => {
        const cur = l.rounds.find((r: any) => r.status === 'current');
        const next = l.rounds.find((r: any) => r.status === 'next');
        return (
          <section key={l.level} className="dlevel">
            <h2>{l.main ? 'MAIN (L1)' : l.level} {cur && <small>Round {cur.seq} · {l.main ? `${cur.format} winner${cur.format === '1' ? '' : 's'}` : cur.format} · {cur.filled}/8</small>}</h2>
            {!cur && <p className="muted">No round open</p>}
            {cur && (
              <ol className="dspots">
                {cur.spots.map((sp: any) => (
                  <li key={sp.name} className={sp.buyer ? 'taken' : sp.reservedNext ? 'reserved next' : sp.reserved ? 'reserved' : 'open'}>
                    <span className="dname">{sp.name}</span>
                    <span className="dbuyer">{sp.buyer ?? (sp.reservedNext ? 'Reserved (next)' : sp.reserved ? 'Reserved' : 'OPEN')}</span>
                  </li>
                ))}
              </ol>
            )}
            {cur?.cards?.some((c: any) => c.division) && (
              <div className="dflips">
                {cur.cards.filter((c: any) => c.division).map((c: any) => (
                  <div key={c.cardNo}>Card {c.cardNo}: <b>{c.division}</b> → {c.winner ?? '—'}</div>
                ))}
              </div>
            )}
            {showNext && next && (
              <div className="dnext">
                Next round ({next.format}): {next.filled}/8 · {next.spots.filter((x: any) => x.buyer).map((x: any) => `${x.name.replace(/^(AFC|NFC) /, '$1 ')}: ${x.buyer}`).join(' · ') || 'no buyers yet'}
              </div>
            )}
          </section>
        );
      })}
      {s.divisionals && params.get('div') !== '0' && !only && (
        <section className="dlevel ddivs">
          <h2>DIVISIONAL BREAK <small>{s.divisionals.filter((d: any) => d.buyer).length}/8</small></h2>
          <ol className="dspots ddivgrid">
            {s.divisionals.map((d: any) => (
              <li key={d.name} className={d.buyer ? 'taken' : 'open'}>
                <span className="dname">{d.name}<small className="dteamsof">{d.teams.join(' · ')}</small></span>
                <span className="dbuyer">{d.buyer ?? 'OPEN'}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {s.teamsLeft && params.get('teams') !== '0' && (
        <div className="dteams">
          <span className="dteams-h">TEAMS LEFT ({s.teamsLeft.length})</span>
          {s.teamsLeft.length ? s.teamsLeft.map((t: string) => <span key={t} className="dteam">{t}</span>) : <span className="dteam">ALL TEAMS TAKEN</span>}
        </div>
      )}
    </div>
  );
}
