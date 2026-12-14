import { useEffect, useState } from 'react';
import { api, subscribe } from './api';
import { parseHits, colorClass } from '../../src/hits';

const nightLabel = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const breakName = (b: any) => `${b.kind === 'divisions' ? 'Divisionals' : 'Teams'} break ${b.seq}`;
const STATE: Record<string, string> = { Selling: 'Selling now', Ripping: 'Last break', Done: 'Done' };

/** Every box break, one night at a time: who had each team (or division) and what they hit. */
export function BreakHistoryTab() {
  const [night, setNight] = useState<string | null>(null);
  const [h, setH] = useState<any | null>(null);
  const [pick, setPick] = useState<string>('all');
  const [find, setFind] = useState('');
  useEffect(() => {
    const load = () => api(`/api/break-history${night ? `?night=${night}` : ''}`).then(setH).catch(() => {});
    load();
    return subscribe('/api/events', load);
  }, [night]);
  if (!h) return <p className="muted">Loading…</p>;
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: h.timeZone, hour: 'numeric', minute: '2-digit' });
  const q = find.trim().toLowerCase().replace(/^@/, '');
  const has = (s: any) => !!q && ((!!s.buyer && s.buyer.toLowerCase().includes(q)) || (!!s.hits && s.hits.toLowerCase().includes(q)));
  const picked = h.breaks.some((b: any) => b.key === pick) ? pick : 'all';
  const shown = h.breaks.filter((b: any) => (picked === 'all' || b.key === picked) && (!q || b.spots.some(has)));
  return (
    <div className="panel history">
      <h2>Break history</h2>
      <p className="hint">Every box break on the Teams and Divisionals tabs, with who had each team and their hits. "Start next box break" keeps the owners here. A night runs 6 AM to 6 AM Central.</p>
      {!h.nights.length ? <p className="muted">No box breaks yet.</p> : (
        <>
          <div className="row wrap">
            <select value={h.night ?? ''} onChange={(e) => { setNight(e.target.value); setPick('all'); }}>
              {h.nights.map((n: any) => <option key={n.night} value={n.night}>{nightLabel(n.night)}: {n.breaks} break{n.breaks === 1 ? '' : 's'}</option>)}
            </select>
            <span className="levelpick">
              <button className={picked === 'all' ? 'on' : ''} onClick={() => setPick('all')}>All breaks</button>
              {[...h.breaks].reverse().map((b: any) => <button key={b.key} className={picked === b.key ? 'on' : ''} onClick={() => setPick(b.key)}>{breakName(b)}</button>)}
            </span>
            <input placeholder="Find a buyer or hit" value={find} onChange={(e) => setFind(e.target.value)} />
          </div>
          {!shown.length && <p className="muted">No breaks match.</p>}
          <div className="histgrid breakgrid">
            {shown.map((b: any) => {
              const sold = b.spots.filter((s: any) => s.buyer).length;
              return (
                <div key={b.key} className={`bcard histround st-${b.state.toLowerCase()}`}>
                  <div className="histhead">
                    <b>{breakName(b)}</b>
                    <span className="muted">{sold} of {b.spots.length} sold</span>
                    <span className="tag st">{STATE[b.state] ?? b.state}</span>
                    <span className="muted">{time(b.startedAt)}{b.endedAt ? ` to ${time(b.endedAt)}` : ''}</span>
                  </div>
                  <table className="tbl small"><tbody>
                    {b.spots.map((s: any) => (
                      <tr key={s.code} className={has(s) ? 'hit' : ''}>
                        <td>{s.label}</td>
                        <td>{s.buyer ?? <span className="muted">(open)</span>}</td>
                        <td className="muted">{s.how ?? ''}</td>
                        <td>{parseHits(s.hits).map((x, j) => <span key={j} className={`hitchip ro ${colorClass(x)}`}>{x.text}</span>)}</td>
                      </tr>
                    ))}
                  </tbody></table>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
