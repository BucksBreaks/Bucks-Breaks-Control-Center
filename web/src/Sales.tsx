import { useEffect, useState, type FormEvent } from 'react';
import { api, subscribe } from './api';

/** Type in something sold off TikTok that is not a spot or a team: a dome, supplies, anything. */
function AddOtherSale({ log, onAdded }: { log: any; onAdded: (night: string) => void }) {
  const [item, setItem] = useState('');
  const [buyer, setBuyer] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [note, setNote] = useState('');
  const [night, setNight] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const nights: string[] = [...new Set<string>([log.tonight, ...log.nights.map((n: any) => n.night)])].sort().reverse();
  const q = Number(qty), p = Number(price);
  const total = price !== '' && Number.isFinite(q) && Number.isFinite(p) ? q * p : null;
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      const r = await api('/api/sales/other', { item, buyer, qty, price, note, night: night || log.tonight });
      setMsg({ ok: true, text: `Added ${q > 1 ? `${q} × ` : ''}${item.trim()}${buyer.trim() ? ` for ${buyer.trim()}` : ''}.` });
      setBuyer(''); setQty('1'); setNote('');
      onAdded(r.night);
    } catch (err: any) { setMsg({ ok: false, text: err.message }); }
    setBusy(false);
  };
  return (
    <form className="other-sale" onSubmit={add}>
      <h3>Add an off-platform sale</h3>
      <p className="hint">For domes, supplies or anything else sold off TikTok. Spots, teams and divisionals marked "Off-platform" show up here on their own.</p>
      <div className="row wrap">
        {log.items.map((it: string) => (
          <button type="button" key={it} className={item === it ? 'on' : ''} onClick={() => setItem(it)}>{it}</button>
        ))}
      </div>
      <div className="row wrap">
        <label>What <input aria-label="What was sold" value={item} onChange={(e) => setItem(e.target.value)} placeholder="Dome, toploaders…" maxLength={80} /></label>
        <label>Buyer <input aria-label="Buyer" value={buyer} onChange={(e) => setBuyer(e.target.value)} placeholder="optional" /></label>
        <label>Qty <input aria-label="Quantity" type="number" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} style={{ width: '4em' }} /></label>
        <label>Price each $<input aria-label="Price each" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} style={{ width: '6em' }} /></label>
        <label>Note <input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Venmo, cash…" /></label>
        <label>Night <select aria-label="Night" value={night || log.tonight} onChange={(e) => setNight(e.target.value)}>
          {nights.map((n) => <option key={n} value={n}>{n === log.tonight ? `Tonight (${nightLabel(n)})` : nightLabel(n)}</option>)}
        </select></label>
        <button type="submit" disabled={busy || !item.trim() || price === ''}>Add sale{total !== null && total > 0 ? ` (${money(total)})` : ''}</button>
      </div>
      {msg && <p className={msg.ok ? 'okc' : 'neg'}>{msg.text}</p>}
    </form>
  );
}

const money = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`;
const nightLabel = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** Off-platform sales (suppy spots, teams, divisionals, and domes or other items typed in), one night at a time. */
export function SalesTab() {
  const [night, setNight] = useState<string | null>(null);
  const [log, setLog] = useState<any | null>(null);
  const load = () => api(`/api/sales${night ? `?night=${night}` : ''}`).then(setLog).catch(() => {});
  const remove = async (s: any) => {
    if (!window.confirm(`Take "${s.what}"${s.buyer ? ` (${s.buyer})` : ''} off the sales log?`)) return;
    await api(`/api/sales/other/${s.otherId}/remove`, {}).catch((e) => window.alert(e.message));
    load();
  };
  useEffect(() => {
    load();
    return subscribe('/api/events', load);
  }, [night]);
  if (!log) return <p className="muted">Loading…</p>;
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: log.timeZone, hour: 'numeric', minute: '2-digit' });
  return (
    <div className="panel">
      <h2>Off-platform sales</h2>
      <p className="hint">Every suppy spot, team and division marked "Off-platform", plus domes and anything else added below, by night. A night runs 6 AM to 6 AM Central, so a stream that goes past midnight stays one night. Removed sales are left out.</p>
      <AddOtherSale log={log} onAdded={(n) => { setNight(n); load(); }} />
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
            <thead><tr><th>Time</th><th>Buyer</th><th>What</th><th>Amount</th><th></th></tr></thead>
            <tbody>
              {log.sales.map((s: any, i: number) => (
                <tr key={i}>
                  <td>{time(s.at)}</td>
                  <td>{s.buyer}</td>
                  <td>{s.what}{s.note && <span className="muted"> ({s.note})</span>}{s.status === 'bumped' && <span className="muted"> (bumped: still needs a spot or refund)</span>}</td>
                  <td>{s.amount === null ? <span className="muted">no price</span> : money(s.amount)}</td>
                  <td>{s.otherId && <button onClick={() => remove(s)}>Remove</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
