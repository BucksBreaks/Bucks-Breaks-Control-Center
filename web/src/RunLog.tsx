import { useState } from 'react';
import { parseHits, serializeHits, Hit, HitColor } from '../../src/hits';

type Act = (path: string, body?: unknown, ok?: string) => Promise<any>;
const ORDER: HitColor[] = ['none', 'paint', 'multi', 'chaser'];
const next = (hits: Hit[], j: number) => hits.map((h, i) => (i === j ? { ...h, color: ORDER[(ORDER.indexOf(h.color) + 1) % ORDER.length], explicit: true } : h));

export function RunLogTab({ runs, act }: { runs: any; act: Act }) {
  const r = runs.active;
  const [name, setName] = useState('');
  const [hit, setHit] = useState('');
  const [buyer, setBuyer] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [paste, setPaste] = useState('');
  const [lastImport, setLastImport] = useState<any | null>(null);
  const doImport = () => act('/api/runs/import', { text: paste }).then((x) => { setLastImport(x); setPaste(''); }).catch(() => {});
  const start = (boxes: number) => act('/api/runs/start', { name, boxes }, `${boxes} box run started`).then(() => setName('')).catch(() => {});
  const add = () => { if (hit.trim()) act('/api/runs/singles', { hit, buyer }, 'Hit logged').then(() => { setHit(''); setBuyer(''); }).catch(() => {}); };
  return (
    <div className="panel">
      <h2>Run log</h2>
      {!r ? (
        <div className="card">
          <p><b>No run open.</b> Start one when you open the first box of a new case run. It stays open across breaks and nights until you end it.</p>
          <div className="row wrap">
            <input placeholder="Name (optional), e.g. Fresh run Dec" value={name} onChange={(e) => setName(e.target.value)} />
            <button className="primary" onClick={() => start(50)}>Start 50 box run</button>
            <button className="primary" onClick={() => start(100)}>Start 100 box run</button>
          </div>
        </div>
      ) : (
        <>
          <div className="card">
            <div className="row wrap">
              <b>{r.name}</b>
              <span className="muted">started {new Date(r.startedAt).toLocaleDateString()}</span>
              <span>Boxes opened: <b>{r.opened}</b> of {r.boxes}</span>
              <button onClick={() => act('/api/runs/boxes', { delta: -1 }).catch(() => {})}>−1</button>
              <button className="primary" onClick={() => act('/api/runs/boxes', { delta: 1 }).catch(() => {})}>+1 box</button>
            </div>
            <div className="runbar"><div style={{ width: `${Math.round((r.opened / r.boxes) * 100)}%` }} /></div>
          </div>
          <Tiles c={r.counts} />
          <h3>Log a single hit (domes and other singles)</h3>
          <div className="row wrap">
            <input style={{ minWidth: 320 }} placeholder="e.g. Emmitt Smith Dome **BLK" value={hit} onChange={(e) => setHit(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
            <input placeholder="Who got it (optional)" value={buyer} onChange={(e) => setBuyer(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
            <button className="primary" onClick={add}>Log hit</button>
          </div>
          <p className="hint">Counted automatically: **BLK = black, SF = speedflex, paint/custom = purple. Tap a hit to set its color: plain → purple (paint/custom) → red (multi) → blue. One hit can count twice, e.g. a custom SF is purple and SF. Hits typed on the Teams and Divisionals tabs come in by themselves while the run is open.</p>
          <details className="card">
            <summary><b>Paste hits from your spreadsheet</b> (for hits from before this run was started in the app)</summary>
            <p className="hint">Copy the rows from your sheet (owner, team, hits, and DIVISIONAL + division if it was a divisional) and paste them here. A blank owner means the owner from the row above.</p>
            <textarea className="paste" rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'OROD\tCOWBOYS\tCEEDEE LAMB FANATICS 1/1\n\t49ERS\tCMC'} />
            <div className="row wrap">
              <button className="primary" disabled={!paste.trim()} onClick={doImport}>Add to this run</button>
              {lastImport && <span className="okc">Added {lastImport.imported} hits. <button className="link" onClick={() => act('/api/runs/import/undo', { batch: lastImport.batch }, 'Import undone').then(() => setLastImport(null)).catch(() => {})}>Undo that import</button></span>}
            </div>
          </details>
          <h3>Hits this run</h3>
          <table className="tbl small"><tbody>
            {r.divs.map((d: any) => {
              const hits = parseHits(d.hits);
              return (
                <tr key={'d' + d.id}><td>{d.team}</td><td>{d.buyer}</td><td>
                  {hits.map((h, j) => <button key={j} className={`hitchip c-${h.color}`} onClick={() => act(`/api/box/teams/${d.id}/hits`, { hits: serializeHits(next(hits, j)) }).catch(() => {})}>{h.text}</button>)}
                </td><td className="muted">{d.board === 'divisions' ? 'divisional' : 'team break'}</td></tr>
              );
            })}
            {r.singles.map((s: any) => {
              const hits = parseHits(s.hit);
              return (
                <tr key={'s' + s.id}><td>{s.team ?? 'Single'}</td><td>{s.buyer ?? ''}</td><td>
                  {hits.map((h, j) => <button key={j} className={`hitchip c-${h.color}`} onClick={() => act(`/api/runs/singles/${s.id}`, { hit: serializeHits(next(hits, j)) }).catch(() => {})}>{h.text}</button>)}
                </td><td>{s.source !== 'single' && <span className="muted">{s.source === 'divisional' ? 'divisional' : 'team break'} · pasted </span>}<button className="link" onClick={() => confirm(`Remove "${s.hit}" from the run log?`) && act(`/api/runs/singles/${s.id}`, { remove: true }, 'Removed').catch(() => {})}>remove</button></td></tr>
              );
            })}
            {r.divs.length + r.singles.length === 0 && <tr><td className="muted">No hits yet this run.</td></tr>}
          </tbody></table>
          <h3>End of the run</h3>
          <div className="row wrap">
            <input placeholder="Type END" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} style={{ width: 110 }} />
            <button className="danger" disabled={confirmText !== 'END'} onClick={() => act('/api/runs/end', {}, 'Run ended and saved').then(() => setConfirmText('')).catch(() => {})}>End this run</button>
          </div>
        </>
      )}
      {runs.past.length > 0 && (
        <>
          <h3>Past runs</h3>
          <table className="tbl small">
            <thead><tr><th>Run</th><th>Boxes</th><th>Hits</th><th>Black</th><th>Purple</th><th>SF</th><th>Blue</th></tr></thead>
            <tbody>{runs.past.map((p: any) => <tr key={p.id}><td>{p.name}</td><td>{p.opened}/{p.boxes}</td><td>{p.counts.hits}</td><td>{p.counts.black}</td><td>{p.counts.purple}</td><td>{p.counts.sf}</td><td>{p.counts.blue}</td></tr>)}</tbody>
          </table>
        </>
      )}
    </div>
  );
}

function Tiles({ c }: { c: any }) {
  const t = [['Black', c.black, 'black'], ['Purple', c.purple, 'purple'], ['SF', c.sf, 'sf'], ['Blue', c.blue, 'blue'], ['All hits', c.hits, 'all']] as const;
  return <div className="tiles">{t.map(([l, v, k]) => <div key={l} className={`tile t-${k}`}><div className="v">{v}</div><div className="l">{l}</div></div>)}</div>;
}
