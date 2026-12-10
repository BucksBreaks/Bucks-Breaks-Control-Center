import { useEffect, useState } from 'react';
import { api, subscribe } from './api';

const money = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`;
const nightLabel = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** Off-platform sales (suppy spots, teams, divisionals), one night at a time. */
export function SalesTab() {
  const [night, setNight] = useState<string | null>(null);
  const [log, setLog] = useState<any | null>(null);
  useEffect(() => {
    const load = () => api(`/api/sales${night ? `?night=${night}` : ''}`).then(setLog).catch(() => {});
    load();
    return subscribe('/api/events', load);
  }, [night]);
  if (!log) return <p className="muted">Loading…</p>;
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: log.timeZone, hour: 'numeric', minute: '2-digit' });
  return (
    <div className="panel">
      <h2>Off-platform sales</h2>
      <p className="hint">Every suppy spot, team and division marked "Off-platform", by night. A night runs 6 AM to 6 AM Central, so a stream that goes past midnight stays one night. Removed sales are left out.</p>
      {!log.nights.length ? <p className="muted">No off-platform sales yet.</p> : (
        <>
          <div className="row wrap">
            <select value={log.night ?? ''} onChange={(e) => setNight(e.target.value)}>
              {log.nights.map((n: any) => <option key={n.night} value={n.night}>{nightLabel(n.night)}: {n.count} sale{n.count === 1 ? '' : 's'}, {money(n.total)}</option>)}
            </select>
            <a className="btn" href={`/api/export/sales.csv?night=${log.night}`}>Download this night (spreadsheet)</a>
          </div>
          <h3 className="sales-total">{nightLabel(log.night)}: {money(log.total)} from {log.sales.length} sale{log.sales.length === 1 ? '' : 's'}</h3>
          {log.missing > 0 && <p className="hint">⚠ {log.missing} sale{log.missing === 1 ? ' has' : 's have'} no price (entered before prices were automatic). The total leaves {log.missing === 1 ? 'it' : 'them'} out.</p>}
          <table className="tbl">
            <thead><tr><th>Time</th><th>Buyer</th><th>What</th><th>Amount</th></tr></thead>
            <tbody>
              {log.sales.map((s: any, i: number) => (
                <tr key={i}>
                  <td>{time(s.at)}</td>
                  <td>{s.buyer}</td>
                  <td>{s.what}{s.status === 'bumped' && <span className="muted"> (bumped: still needs a spot or refund)</span>}</td>
                  <td>{s.amount === null ? <span className="muted">no price</span> : money(s.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
