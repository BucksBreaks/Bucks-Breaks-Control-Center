import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';

type Act = (path: string, body?: unknown, ok?: string) => Promise<any>;
const money = (n: number | null | undefined) => (n === null || n === undefined ? '' : `$${Number(n).toFixed(Number(n) % 1 ? 2 : 0)}`);
const DIVS = ['AFC East', 'AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West'];

// ---------------------------------------------------------------- Teams tab
export function TeamsTab({ s, box, act }: { s: any; box: any; act: Act }) {
  const target = s.tiktok.mode === 'rehearsal' ? 'rehearsal' : s.liveConfigured ? 'live' : 'rehearsal';
  const [confirmText, setConfirmText] = useState('');
  const owned = box.teams.filter((t: any) => t.sale).length;
  return (
    <div className="panel">
      <h2>Box break teams <span className="muted">({owned} of 32 taken)</span></h2>
      <ListingCard box={box} act={act} target={target} />
      <OverlayCard box={box} act={act} />
      <div className="teamgrid">
        {DIVS.map((d) => (
          <div key={d} className="teamdiv">
            <h3>{d}</h3>
            {box.teams.filter((t: any) => t.division === d).map((t: any) => <TeamRow key={t.abbr} t={t} s={s} act={act} autoPull={s.tiktok.autoPull && box.listing && box.listing.mode === s.tiktok.mode} />)}
          </div>
        ))}
      </div>
      {s.tiktok.mode === 'rehearsal' && <PracticeTeamOrder box={box} act={act} />}
      <h3>After the break</h3>
      <div className="row wrap">
        <a className="btn" href="/api/export/teams.csv">Download team list (spreadsheet)</a>
        <input placeholder="Type NEW" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} style={{ width: 110 }} />
        <button className="danger" disabled={confirmText !== 'NEW'} onClick={() => act('/api/box/new-break', { confirm: 'NEW' }, 'Board emptied for the next box break. Giveaway entries keep counting.').then(() => setConfirmText('')).catch(() => {})}>Start next box break (empty the board)</button>
      </div>
      <p className="hint">Starting the next break keeps tonight's owners in history and in the giveaway count. It does not restock anything in TikTok.</p>
    </div>
  );
}

function ListingCard({ box, act, target }: { box: any; act: Act; target: string }) {
  const [open, setOpen] = useState(!box.listing);
  const [choices, setChoices] = useState<any[] | null>(null);
  const [pid, setPid] = useState('');
  const [preview, setPreview] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const L = box.listing;
  const find = () => { setBusy(true); api(`/api/box/listings?target=${target}`).then(setChoices).catch((e) => alert(e.message)).finally(() => setBusy(false)); };
  const look = (productId: string) => { setBusy(true); setPid(productId); act('/api/box/listing/preview', { target, productId }).then(setPreview).catch(() => {}).finally(() => setBusy(false)); };
  const use = () => act('/api/box/listing/use', { target, productId: preview.productId }, 'Team listing saved. Prices are locked in from TikTok.').then(() => { setOpen(false); setPreview(null); setChoices(null); }).catch(() => {});
  return (
    <div className="card listingcard">
      {L ? (
        <div className="row wrap">
          <span><b>Listing:</b> {L.title} <span className="muted">({L.count} teams, {L.mode === 'live' ? 'real TikTok' : 'practice shop'}, prices read {new Date(L.readAt).toLocaleTimeString()})</span></span>
          {L.mode !== L.activeMode && L.activeMode !== 'off' && <span className="neg">This listing was read in {L.mode} mode; team orders are only filled in that mode.</span>}
          <button onClick={() => act('/api/box/listing/use', { target: L.mode, productId: L.productId }, 'Prices re-read from TikTok').catch(() => {})}>Re-read prices</button>
          <button onClick={() => setOpen(!open)}>{open ? 'Close' : 'Change listing'}</button>
        </div>
      ) : <p><b>No team listing picked yet.</b> Pick it so TikTok team orders fill in by themselves and prices are filled for you. You can still give out teams by hand without one.</p>}
      {L?.problems?.length > 0 && <ul className="problems">{L.problems.map((p: string) => <li key={p}>⚠ {p}</li>)}</ul>}
      {open && (
        <div className="picker">
          <div className="row wrap">
            <button className="primary" disabled={busy} onClick={find}>{busy ? 'Reading TikTok…' : `Show my ${target === 'live' ? 'TikTok' : 'practice shop'} listings`}</button>
            <span className="muted">or paste the product ID / Seller Center link:</span>
            <input value={pid} onChange={(e) => setPid(e.target.value)} placeholder="Product ID or link" />
            <button disabled={!pid || busy} onClick={() => look(pid)}>Check it</button>
          </div>
          {choices && (
            <table className="tbl small"><tbody>
              {choices.map((c) => <tr key={c.productId}><td>{c.title}</td><td className="muted">{c.skus} variants</td><td><button onClick={() => look(c.productId)}>Check this one</button></td></tr>)}
              {choices.length === 0 && <tr><td className="muted">No other active listings found. Paste the product ID instead.</td></tr>}
            </tbody></table>
          )}
          {preview && (
            <div className="preview">
              <h3>{preview.title}</h3>
              <p className="hint">Check every team and price against Seller Center before you use it. Nothing in TikTok was changed by reading it.</p>
              {preview.problems.length > 0 && <ul className="problems">{preview.problems.map((p: string) => <li key={p}>⚠ {p}</li>)}</ul>}
              <table className="tbl small"><thead><tr><th>Team</th><th>TikTok variant</th><th>Price</th><th>SKU</th></tr></thead><tbody>
                {preview.teams.map((t: any) => <tr key={t.abbr}><td><b>{t.abbr}</b></td><td>{t.variant}</td><td>{money(t.price)}</td><td className="muted">{t.skuId}</td></tr>)}
              </tbody></table>
              <div className="row"><button className="primary" onClick={use}>Use this listing</button><button onClick={() => setPreview(null)}>Cancel</button></div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function OverlayCard({ box, act }: { box: any; act: Act }) {
  const o = box.overlay;
  const [edit, setEdit] = useState(false);
  const [url, setUrl] = useState(o.url);
  const status = !o.on ? 'Off: the stream board is not touched.' : o.error ? `Problem: ${o.error} (retrying)` : o.lastOkAt ? `On: synced ${new Date(o.lastOkAt).toLocaleTimeString()}` : 'On: connecting…';
  return (
    <div className="card">
      <div className="row wrap">
        <b>Stream board (32 teams):</b>
        <span className={o.on ? (o.error ? 'neg' : 'okc') : 'muted'}>{status}</span>
        <button className={o.on ? 'on primary' : 'primary'} onClick={() => act('/api/overlay', { on: !o.on }, o.on ? 'Stream board sync OFF' : 'Stream board sync ON: taken teams are crossed off').catch(() => {})}>{o.on ? 'Sync is ON (tap to turn off)' : 'Turn on sync'}</button>
        <button className="link" onClick={() => setEdit(!edit)}>address</button>
      </div>
      {o.on && <p className="hint">While sync is on, this tab decides which teams are crossed off. Use this tab rather than the old team controller page.</p>}
      {edit && (
        <div className="row wrap">
          <input style={{ minWidth: 420 }} value={url} onChange={(e) => setUrl(e.target.value)} />
          <button onClick={() => act('/api/overlay', { on: o.on, url }, 'Address saved').then(() => setEdit(false)).catch(() => {})}>Save</button>
        </div>
      )}
    </div>
  );
}

function TeamRow({ t, s, act, autoPull }: { t: any; s: any; act: Act; autoPull: boolean }) {
  const [open, setOpen] = useState(false);
  const sale = t.sale;
  if (!sale) return <OpenTeam t={t} s={s} act={act} open={open} setOpen={setOpen} />;
  const tag = sale.kind === 'tiktok' ? 'TikTok' : sale.kind === 'suppy' ? 'Main credit' : sale.payment === 'credit' ? 'Credit' : sale.payment === 'offplatform' ? 'Off-platform' : 'Manual';
  return (
    <div className={`teamrow taken ${sale.kind === 'suppy' ? 'suppy' : ''} ${sale.flag ? 'flagged' : ''}`}>
      <div className="teamline" onClick={() => setOpen(!open)}>
        <span className="tname">{t.name}</span>
        <span className="who">{sale.buyer}</span>
        <span className={`kind k-${sale.kind}`}>{tag}</span>
        {sale.price !== null && <span className="muted">{money(sale.price)}</span>}
        {sale.due > 0 && <span className="neg">owes {money(sale.due)}</span>}
        {autoPull && !sale.stockDone && !sale.stockError && <span className="pulling">Pulling…</span>}
        {!sale.stockDone && sale.stockError && <span className="neg" title={sale.stockError}>Pull FAILED: retrying</span>}
      </div>
      {sale.flag && <div className="flag">⚠ {sale.flag} <button className="link" onClick={() => act(`/api/box/teams/${sale.id}/clear-flag`)}>OK</button></div>}
      <Hits sale={sale} act={act} />
      {open && (
        <div className="menu">
          {sale.creditUsed > 0 && <span className="muted">Credit used: {money(sale.creditUsed)}</span>}
          <button className="danger" onClick={() => {
            if (confirm(`Clear the ${t.name} from ${sale.buyer}?${sale.creditUsed > 0 ? `\n\n${money(sale.creditUsed)} credit goes back to ${sale.buyer}.` : ''}${sale.kind === 'tiktok' ? '\n\nThis is a paid TikTok order. Only clear it if it was cancelled or refunded.' : ''}\n\nRestock the team in Seller Center if it should be sold again.`))
              act(`/api/box/teams/${sale.id}/remove`, {}, 'Team cleared').then(() => setOpen(false)).catch(() => {});
          }}>Clear team</button>
          <button className="ghost" onClick={() => setOpen(false)}>Close</button>
        </div>
      )}
    </div>
  );
}

function Hits({ sale, act }: { sale: any; act: Act }) {
  const [v, setV] = useState(sale.hits ?? '');
  useEffect(() => setV(sale.hits ?? ''), [sale.hits]);
  const save = () => { if ((sale.hits ?? '') !== v) act(`/api/box/teams/${sale.id}/hits`, { hits: v }, 'Hits saved').catch(() => {}); };
  return <input className="hits" placeholder="Hits (type as you rip, Enter)" value={v} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

function OpenTeam({ t, s, act, open, setOpen }: { t: any; s: any; act: Act; open: boolean; setOpen: (b: boolean) => void }) {
  const [buyer, setBuyer] = useState('');
  const [how, setHow] = useState('suppy');
  const [price, setPrice] = useState('');
  const bal = useMemo(() => Number(s.credits.find((c: any) => c.buyer_key === buyer.trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' '))?.balance ?? 0), [s.credits, buyer]);
  const p = price !== '' ? Number(price) : t.price;
  const usesCredit = how === 'suppy' || how === 'credit';
  const submit = () => {
    if (!buyer.trim()) return;
    act('/api/box/teams', { team: t.abbr, buyer, how: how === 'suppy' ? 'suppy' : 'bought', payment: how === 'suppy' ? 'credit' : how, price: price === '' ? null : price })
      .then((r) => {
        const msg = r.leftover === null || r.leftover === undefined ? `${buyer} has the ${t.name}.`
          : r.due > 0 ? `${buyer} has the ${t.name}: ${money(r.creditUsed)} credit used, OWES ${money(r.due)}.`
          : `${buyer} has the ${t.name}: ${money(r.creditUsed)} credit used, ${money(r.leftover)} credit left.`;
        alert(msg);
        setBuyer(''); setPrice(''); setOpen(false);
      }).catch(() => {});
  };
  return (
    <div className="teamrow open">
      <div className="teamline" onClick={() => setOpen(!open)}>
        <span className="tname">{t.name}</span><span className="muted">open</span>{t.price !== null && <span className="muted">{money(t.price)}</span>}
      </div>
      {open && (
        <div className="menu">
          <input autoFocus placeholder="Buyer" value={buyer} onChange={(e) => setBuyer(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
          <select value={how} onChange={(e) => setHow(e.target.value)}>
            <option value="suppy">Won on suppy (use Main credit)</option>
            <option value="offplatform">Bought outright: off-platform</option>
            <option value="credit">Bought outright: credit</option>
            <option value="other">Bought outright: other</option>
          </select>
          <input className="small" inputMode="decimal" placeholder={t.price !== null ? String(t.price) : 'price $'} value={price} onChange={(e) => setPrice(e.target.value)} />
          {usesCredit && buyer.trim() && p !== null && (
            <span className={bal >= p ? 'okc' : 'neg'}>Credit {money(bal)} → {bal >= p ? `${money(bal - p)} left` : `owes ${money(p - Math.max(0, bal))}`}</span>
          )}
          <button className="primary" onClick={submit}>Give team</button>
          <button className="ghost" onClick={() => setOpen(false)}>Close</button>
        </div>
      )}
    </div>
  );
}

function PracticeTeamOrder({ box, act }: { box: any; act: Act }) {
  const [team, setTeam] = useState('BUF');
  const [buyer, setBuyer] = useState('');
  return (
    <div className="rehearsal">
      <h3>Practice shop: buy a team</h3>
      <div className="row wrap">
        <select value={team} onChange={(e) => setTeam(e.target.value)}>{box.teams.map((t: any) => <option key={t.abbr} value={t.abbr}>{t.city} {t.name}</option>)}</select>
        <input placeholder="Buyer name (random if empty)" value={buyer} onChange={(e) => setBuyer(e.target.value)} />
        <button className="primary" onClick={() => act('/api/rehearsal/team-order', { team, buyer: buyer || `Fan${Math.floor(Math.random() * 900 + 100)}` }, 'Practice team order paid: watch it fill in').then(() => setBuyer('')).catch(() => {})}>Buy team (paid)</button>
      </div>
      <p className="hint">Pick "Practice 10 Box Team Break" as the listing above first.</p>
    </div>
  );
}

// ---------------------------------------------------------------- Giveaway tab
export function GiveawayTab({ box, act }: { box: any; act: Act }) {
  const e = box.entries;
  const [buyer, setBuyer] = useState('');
  const [n, setN] = useState('');
  const [note, setNote] = useState('');
  const [skipPrev, setSkipPrev] = useState(true);
  const [confirmText, setConfirmText] = useState('');
  const [big, setBig] = useState(false);
  const w = box.weights;
  const prevWinners = new Set(box.draws.map((d: any) => d.winner.toLowerCase()));
  const pool = e.rows.filter((r: any) => r.total > 0 && !(skipPrev && prevWinners.has(r.name.toLowerCase()))).map((r: any) => ({ name: r.name, entries: r.total }));
  const copyList = () => navigator.clipboard.writeText(e.rows.map((r: any) => `${r.name}\t${r.total}`).join('\n')).then(() => alert('Copied: name and entries, one per line.'));
  return (
    <div className="panel">
      <h2>Helmet giveaway <span className="muted">({e.total} entries, {e.rows.length} people)</span></h2>
      <p className="hint">Counted automatically since {new Date(e.since).toLocaleString()}: L3 spot = {w.L3}, L2 spot = {w.L2}, L1 spot = {w.L1}, team bought outright = {w.TEAM}. Credit and off-platform count. Moving up a level and teams won with Main credit earn nothing extra.</p>
      <Wheel pool={pool} act={act} skipPrev={skipPrev} big={big} setBig={setBig} />
      <label className="row"><input type="checkbox" checked={skipPrev} onChange={(ev) => setSkipPrev(ev.target.checked)} /> Skip people who already won in this count</label>
      {box.draws.length > 0 && (
        <>
          <h3>Winners this count</h3>
          <table className="tbl small"><tbody>
            {box.draws.map((d: any) => <tr key={d.id}><td>{new Date(d.created_at).toLocaleTimeString()}</td><td><b>{d.winner}</b></td><td className="muted">{d.winner_entries} of {d.total_entries} entries</td></tr>)}
          </tbody></table>
        </>
      )}
      <h3>Entries</h3>
      <table className="tbl">
        <thead><tr><th>Name</th><th>Entries</th><th className="muted">L3</th><th className="muted">L2</th><th className="muted">L1</th><th className="muted">Teams</th><th className="muted">+/-</th></tr></thead>
        <tbody>
          {e.rows.map((r: any) => (
            <tr key={r.key} onClick={() => setBuyer(r.name)}><td>{r.name}</td><td><b>{r.total}</b></td><td className="muted">{r.l3 || ''}</td><td className="muted">{r.l2 || ''}</td><td className="muted">{r.l1 || ''}</td><td className="muted">{r.teams || ''}</td><td className="muted">{r.adjust || ''}</td></tr>
          ))}
          {e.rows.length === 0 && <tr><td className="muted">No entries yet. They appear as spots and teams are bought.</td></tr>}
        </tbody>
      </table>
      <h3>Add or take away entries</h3>
      <div className="row wrap">
        <input placeholder="Name" value={buyer} onChange={(ev) => setBuyer(ev.target.value)} />
        <input className="small" placeholder="+5 or -2" value={n} onChange={(ev) => setN(ev.target.value)} />
        <input placeholder="Why (optional)" value={note} onChange={(ev) => setNote(ev.target.value)} />
        <button className="primary" onClick={() => act('/api/giveaway/adjust', { buyer, entries: Number(n), note }, 'Entries updated').then(() => { setN(''); setNote(''); }).catch(() => {})}>Save</button>
      </div>
      <h3>Share and reset</h3>
      <div className="row wrap">
        <a className="btn" href="/api/export/entries.csv">Download entries (spreadsheet)</a>
        <button onClick={copyList}>Copy list</button>
        <input placeholder="Type NEW" value={confirmText} onChange={(ev) => setConfirmText(ev.target.value)} style={{ width: 110 }} />
        <button className="danger" disabled={confirmText !== 'NEW'} onClick={() => act('/api/giveaway/new-count', { confirm: 'NEW' }, 'New giveaway count started').then(() => setConfirmText('')).catch(() => {})}>Start a new count</button>
      </div>
      <p className="hint">Start a new count at the beginning of each giveaway (each night or each helmet). Old counts and winners stay in the history.</p>
    </div>
  );
}

const COLORS = ['#ff5a0a', '#111111', '#ff9a1f', '#2a2a2a', '#e04a00', '#3a3a3a'];

function Wheel({ pool, act, skipPrev, big, setBig }: { pool: { name: string; entries: number }[]; act: Act; skipPrev: boolean; big: boolean; setBig: (b: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [segs, setSegs] = useState(pool);
  const [angle, setAngle] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [winner, setWinner] = useState<string | null>(null);
  const angleRef = useRef(0);
  const key = JSON.stringify(pool);
  useEffect(() => { if (!spinning) setSegs(pool); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = canvas.current; if (!c) return;
    const ctx = c.getContext('2d')!;
    const size = c.width; const R = size / 2 - 8;
    ctx.clearRect(0, 0, size, size);
    const total = segs.reduce((a, s) => a + s.entries, 0);
    ctx.save(); ctx.translate(size / 2, size / 2); ctx.rotate(angle);
    if (!total) { ctx.fillStyle = '#222'; ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fill(); }
    let a0 = 0;
    segs.forEach((s, i) => {
      const a1 = a0 + (s.entries / total) * Math.PI * 2;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, a0, a1); ctx.closePath();
      ctx.fillStyle = segs.length > 1 && i === segs.length - 1 && i % COLORS.length === 0 ? COLORS[2] : COLORS[i % COLORS.length];
      ctx.fill(); ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.stroke();
      if (a1 - a0 > 0.07) {
        ctx.save(); ctx.rotate((a0 + a1) / 2); ctx.textAlign = 'right'; ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.max(11, Math.min(22, size / 28))}px Arial`;
        ctx.fillText(s.name.slice(0, 18), R - 12, 6); ctx.restore();
      }
      a0 = a1;
    });
    ctx.restore();
    ctx.beginPath(); ctx.arc(size / 2, size / 2, size * 0.07, 0, Math.PI * 2); ctx.fillStyle = '#000'; ctx.fill(); ctx.strokeStyle = '#ff9a1f'; ctx.lineWidth = 4; ctx.stroke();
    // pointer at the top
    ctx.beginPath(); ctx.moveTo(size / 2 - 18, 2); ctx.lineTo(size / 2 + 18, 2); ctx.lineTo(size / 2, 40); ctx.closePath(); ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = '#000'; ctx.stroke();
  }, [segs, angle, big]);

  const spin = async () => {
    if (spinning) return;
    setWinner(null);
    let r: any;
    try { r = await act('/api/giveaway/draw', { excludePrevious: skipPrev }); } catch { return; }
    const p: { name: string; entries: number }[] = r.pool;
    setSegs(p);
    const total = p.reduce((a, s) => a + s.entries, 0);
    // land on the drawn ticket: ticket k sits at fraction (k - 0.5) / total of the wheel
    const at = ((r.ticket - 0.5) / total) * Math.PI * 2;
    const start = angleRef.current % (Math.PI * 2);
    let end = -Math.PI / 2 - at;
    while (end < start) end += Math.PI * 2;
    end += Math.PI * 2 * 6;
    const t0 = performance.now(); const dur = 6500;
    setSpinning(true);
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - k, 4);
      const a = start + (end - start) * ease;
      angleRef.current = a; setAngle(a);
      if (k < 1) requestAnimationFrame(step); else { setSpinning(false); setWinner(r.winner); }
    };
    requestAnimationFrame(step);
  };

  const body = (
    <div className={big ? 'wheelwrap big' : 'wheelwrap'}>
      {big && <img className="wheellogo" src="/logo.jpg" alt="" />}
      <canvas ref={canvas} width={big ? 720 : 440} height={big ? 720 : 440} />
      <div className="wheelside">
        {winner ? <div className="winnerbox">🏆 <b>{winner}</b></div> : <div className="muted">{segs.length} people · {segs.reduce((a, s) => a + s.entries, 0)} entries</div>}
        <button className="primary bigbtn" disabled={spinning || !segs.length} onClick={spin}>{spinning ? 'Spinning…' : 'Spin the wheel'}</button>
        <button onClick={() => setBig(!big)}>{big ? 'Exit recording view' : 'Recording view (full screen)'}</button>
      </div>
    </div>
  );
  return body;
}
