import { useEffect, useState } from 'react';
import { api, subscribe } from './api';

const nightLabel = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** Every suppy round, newest first, one night at a time: who had each division and who won the flips. */
export function HistoryTab({ levels }: { levels: string[] }) {
  const [night, setNight] = useState<string | null>(null);
  const [h, setH] = useState<any | null>(null);
  const [level, setLevel] = useState<string>('all');
  const [find, setFind] = useState('');
  useEffect(() => {
    const load = () => api(`/api/history${night ? `?night=${night}` : ''}`).then(setH).catch(() => {});
    load();
    return subscribe('/api/events', load);
  }, [night]);
  if (!h) return <p className="muted">Loading…</p>;
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: h.timeZone, hour: 'numeric', minute: '2-digit' });
  const q = find.trim().toLowerCase().replace(/^@/, '');
  const has = (name: string | null) => !!q && !!name && name.toLowerCase().includes(q);
  const shown = h.rounds.filter((r: any) => (level === 'all' || r.level === level)
    && (!q || r.spots.some((s: any) => has(s.buyer)) || r.flips.some((f: any) => has(f.winner)) || r.removed.some((x: any) => has(x.buyer))));
  const allLevels = [...new Set<string>([...levels, ...h.rounds.map((r: any) => r.level as string)])].sort().reverse();
  return (
    <div className="panel history">
      <h2>Round history</h2>
      <p className="hint">Every suppy round, including finished and cleared ones, with who had each division. Finishing, clearing or removing a round never deletes its buyers. A night runs 6 AM to 6 AM Central.</p>
      {!h.nights.length ? <p className="muted">No rounds yet.</p> : (
        <>
          <div className="row wrap">
            <select value={h.night ?? ''} onChange={(e) => setNight(e.target.value)}>
              {h.nights.map((n: any) => <option key={n.night} value={n.night}>{nightLabel(n.night)}: {n.rounds} round{n.rounds === 1 ? '' : 's'}</option>)}
            </select>
            <span className="levelpick">
              {['all', ...allLevels].map((l) => <button key={l} className={level === l ? 'on' : ''} onClick={() => setLevel(l)}>{l === 'all' ? 'All levels' : l}</button>)}
            </span>
            <input placeholder="Find a buyer" value={find} onChange={(e) => setFind(e.target.value)} />
          </div>
          {!shown.length && <p className="muted">No rounds match.</p>}
          <div className="histgrid">
            {shown.map((r: any) => (
              <div key={r.id} className={`bcard histround st-${r.state.toLowerCase()}`}>
                <div className="histhead">
                  <b>{r.level} · Round {r.seq}</b>
                  <span className="muted">{r.level === 'L1' ? `${r.format} winner${r.format === '1' ? '' : 's'}` : r.format}</span>
                  <span className="tag st">{r.state}</span>
                  <span className="muted">{time(r.openedAt)}{r.endedAt ? ` to ${time(r.endedAt)}` : ''}</span>
                </div>
                <table className="tbl small"><tbody>
                  {r.spots.map((s: any) => (
                    <tr key={s.division} className={has(s.buyer) ? 'hit' : ''}>
                      <td>{s.division}</td><td>{s.buyer ?? <span className="muted">(open)</span>}</td><td className="muted">{s.how && s.how !== 'Pluck' ? s.how : ''}</td>
                    </tr>
                  ))}
                </tbody></table>
                {r.flips.length > 0 && <p className="flipsline"><b>Flips:</b> {r.flips.map((f: any) => `#${f.card} ${f.division}: ${f.winner ?? '?'}${f.team ? ` (took ${f.team})` : f.credit ? ` ($${f.credit} credit)` : ''}`).join(' · ')}</p>}
                {r.removed.length > 0 && <p className="muted small">Removed: {r.removed.map((x: any) => `${x.buyer} (${x.division})`).join(', ')}</p>}
                {r.bumped.length > 0 && <p className="neg small">Bumped, still needs a spot: {r.bumped.map((x: any) => `${x.buyer} (${x.division})`).join(', ')}</p>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
