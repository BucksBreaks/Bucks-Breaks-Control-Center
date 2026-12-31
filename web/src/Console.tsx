import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, subscribe, coalesced } from './api';
import { TeamsTab, GiveawayTab } from './Box';
import { RunLogTab } from './RunLog';
import { SalesTab } from './Sales';
import { HistoryTab } from './History';
import { BreakHistoryTab } from './BreakHistory';
import { BuyerList, CreditCheck, StateCtx, useConsoleState, keyOf } from './Names';

type State = any;
const DIVS = ['AFC East', 'AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West'];
const ago = (t: string | null) => {
  if (!t) return 'never';
  const s = Math.max(0, Math.round((Date.now() - new Date(t).getTime()) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

// ---------------------------------------------------------------- shell
export function Console() {
  const [s, setS] = useState<State | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [tab, setTab] = useState<'board' | 'history' | 'teams' | 'divisionals' | 'breaks' | 'runlog' | 'giveaway' | 'sales' | 'alerts' | 'credit' | 'tiktok' | 'settings'>('board');
  const [box, setBox] = useState<any | null>(null);
  const [runs, setRuns] = useState<any | null>(null);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const load = useCallback(() => Promise.all([
    api('/api/state').then((x) => { setS(x); setNeedLogin(false); }).catch((e: ApiError) => { if (e.status === 401) setNeedLogin(true); }),
    api('/api/box').then(setBox).catch(() => {}),
    api('/api/runs').then(setRuns).catch(() => {}),
  ]), []);
  // Taps and live updates share one refresh at a time, so a busy stream never stacks up full reloads.
  const refresh = useMemo(() => coalesced(load), [load]);
  useEffect(() => { refresh(); return subscribe('/api/events', refresh); }, [refresh]);

  const say = (text: string, bad = false) => {
    setToast({ text, bad });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), bad || text.length > 90 ? 7000 : 2500);
  };
  /** Every action: call the API, show the error in plain words, refresh. */
  const act = async (path: string, body: unknown = {}, ok?: string | ((r: any) => string)) => {
    try {
      const r = await api(path, body);
      if (ok) say(typeof ok === 'function' ? ok(r) : ok);
      refresh();
      return r;
    } catch (e: any) {
      say(e.message, true);
      refresh();
      throw e;
    }
  };

  if (needLogin) return <Login onDone={load} />;
  if (!s) return <div className="page"><p className="muted">Loading…</p></div>;
  const open = s.alerts.length;
  const tk = s.tiktok;
  const tkStatus = tk.mode === 'off' ? { cls: 'grey', text: 'Auto-fill OFF' }
    : tk.lastError && tk.failures > 0 ? { cls: 'red', text: `TikTok problem: ${tk.lastError}` }
    : !tk.lastOkAt || Date.now() - new Date(tk.lastOkAt).getTime() > 30000 ? { cls: 'amber', text: `Auto-fill ${tk.mode === 'rehearsal' ? '(REHEARSAL)' : 'LIVE'}: waiting for TikTok` }
    : { cls: 'green', text: `Auto-fill ${tk.mode === 'rehearsal' ? 'REHEARSAL' : 'LIVE'} · checked ${ago(tk.lastOkAt)}` };

  return (
    <StateCtx.Provider value={s}>
    <div className="page">
      <BuyerList s={s} />
      <header className="top">
        <img className="logo" src="/logo.png" alt="" /><strong className="brand">Bucks Breaks <span>Control Center</span></strong>
        <button className={`pill ${tkStatus.cls}`} onClick={() => setTab('tiktok')} title="TikTok auto-fill status">{tkStatus.text}</button>
        <nav>
          {(['board', 'history', 'teams', 'divisionals', 'breaks', 'runlog', 'giveaway', 'sales', 'alerts', 'credit', 'tiktok', 'settings'] as const).map((t) => (
            <button key={t} className={tab === t ? 'tab on' : 'tab'} onClick={() => setTab(t)}>
              {t === 'board' ? 'Suppy' : t === 'history' ? 'Round history' : t === 'teams' ? 'Teams' : t === 'divisionals' ? 'Divisionals' : t === 'breaks' ? 'Break history' : t === 'runlog' ? 'Run log' : t === 'giveaway' ? 'Giveaway' : t === 'sales' ? 'Sales log' : t === 'alerts' ? <>Alerts{open > 0 && <span className="badge">{open}</span>}</> : t === 'credit' ? 'Credit' : t === 'tiktok' ? 'TikTok' : 'Settings'}
            </button>
          ))}
        </nav>
      </header>
      {open > 0 && tab === 'board' && (
        <div className="alertbar" onClick={() => setTab('alerts')}>⚠ {s.alerts[0].message}{open > 1 ? ` (+${open - 1} more)` : ''}</div>
      )}
      {tab === 'board' && <Board s={s} act={act} />}
      {tab === 'teams' && (box ? <TeamsTab key="teams" s={s} box={box} act={act} kind="teams" /> : <p className="muted">Loading…</p>)}
      {tab === 'divisionals' && (box ? <TeamsTab key="divisions" s={s} box={box} act={act} kind="divisions" /> : <p className="muted">Loading…</p>)}
      {tab === 'runlog' && (runs ? <RunLogTab runs={runs} act={act} /> : <p className="muted">Loading…</p>)}
      {tab === 'giveaway' && (box ? <GiveawayTab box={box} act={act} /> : <p className="muted">Loading…</p>)}
      {tab === 'history' && <HistoryTab levels={s.levels} />}
      {tab === 'breaks' && <BreakHistoryTab />}
      {tab === 'sales' && <SalesTab />}
      {tab === 'alerts' && <Alerts s={s} act={act} />}
      {tab === 'credit' && <Credit s={s} act={act} />}
      {tab === 'tiktok' && <TikTokTab s={s} act={act} />}
      {tab === 'settings' && <Settings s={s} act={act} />}
      {toast && <div className={`toast ${toast.bad ? 'bad' : ''}`} onClick={() => setToast(null)}>{toast.text}</div>}
    </div>
    </StateCtx.Provider>
  );
}

type Act = (path: string, body?: unknown, ok?: string | ((r: any) => string)) => Promise<any>;

function Login({ onDone }: { onDone: () => void }) {
  const [p, setP] = useState('');
  const [err, setErr] = useState('');
  return (
    <form className="login" onSubmit={async (e) => { e.preventDefault(); try { await api('/api/login', { passcode: p }); onDone(); } catch (x: any) { setErr(x.message); } }}>
      <img className="logo-big" src="/logo.png" alt="Bucks Breaks Rips" /><h1>Control Center</h1>
      <input autoFocus type="password" placeholder="Passcode" value={p} onChange={(e) => setP(e.target.value)} />
      <button className="primary">Enter</button>
      {err && <p className="error">{err}</p>}
    </form>
  );
}

// ---------------------------------------------------------------- board
function Board({ s, act }: { s: State; act: Act }) {
  return (
    <>
      <div className="row wrap overlaypin">
        <span className="muted">Stream overlay:</span>
        <button className={!s.suppyPin ? 'on' : ''} onClick={() => act('/api/suppy-overlay/pin', { level: null }, 'Overlay follows the level being sold')}>Auto</button>
        {s.levels.map((l: string, i: number) => <button key={l} className={s.suppyPin === l ? 'on' : ''} onClick={() => act('/api/suppy-overlay/pin', { level: l }, `Overlay pinned to ${l}`)}>{i === s.levels.length - 1 && s.levels.length > 1 ? 'Main' : l}</button>)}
      </div>
      <div className={`board cols-${s.view.length}`}>
        {s.view.map((lv: any) => <LevelColumn key={lv.level} lv={lv} s={s} act={act} />)}
      </div>
    </>
  );
}

function LevelColumn({ lv, s, act }: { lv: any; s: State; act: Act }) {
  const cur = lv.rounds.find((r: any) => r.status === 'current');
  const next = lv.rounds.find((r: any) => r.status === 'next');
  return (
    <section className="level">
      <h2>{lv.main ? 'L1 · MAIN' : lv.level}</h2>
      <LevelPrices level={lv.level} s={s} act={act} />
      {cur ? <RoundPanel r={cur} lv={lv} s={s} act={act} /> : <OpenRound lv={lv} act={act} label={`Open ${lv.level} round`} />}
      {cur && !next && <OpenRound lv={lv} act={act} label={`Open NEXT ${lv.level} round`} subtle />}
      {next && <RoundPanel r={next} lv={lv} s={s} act={act} />}
    </section>
  );
}

const dollars = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`;

/** What a level's TikTok listings cost, and changing it without opening Seller Center. */
function LevelPrices({ level, s, act }: { level: string; s: State; act: Act }) {
  const rows = (s.suppyPrices ?? []).filter((p: any) => p.level === level);
  const [edit, setEdit] = useState<string | null>(null);
  const [val, setVal] = useState('');
  const [busy, setBusy] = useState(false);
  const off = s.tiktok.mode === 'off';
  const save = async (p: any) => {
    setBusy(true);
    try {
      const v = await act('/api/listing-price/preview', { productId: p.productId, price: val });
      const where = v.mode === 'rehearsal' ? 'the PRACTICE shop' : 'TikTok (LIVE)';
      const was = v.current.length ? v.current.map(dollars).join(' / ') : 'unknown';
      if (!confirm(`Change the ${v.label} price in ${where}?\n\n${was}  →  ${dollars(v.price)}\n\nAll 8 divisions on that listing change.`
        + (v.bigJump ? '\n\n⚠ That is a big change. Check for a typo.' : ''))) return;
      await act('/api/listing-price', { productId: p.productId, price: val }, (r) => r.message);
      setEdit(null);
    } catch { /* the toast already shows it */ } finally { setBusy(false); }
  };
  return (
    <div className="levelprices row wrap">
      {rows.map((p: any) => edit === p.productId ? (
        <form key={p.productId} className="priceedit" onSubmit={(e) => { e.preventDefault(); if (val && !busy) save(p); }}>
          <span>{p.format === 'MAIN' ? 'Main' : p.format} $</span>
          <input autoFocus className="small" inputMode="decimal" aria-label={`New ${p.label} price`} value={val} onChange={(e) => setVal(e.target.value)} />
          <button className="primary" disabled={busy || !val}>{busy ? 'Changing…' : 'Change in TikTok'}</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => setEdit(null)}>×</button>
        </form>
      ) : (
        <button key={p.productId} className="link" disabled={off || busy} title={off ? 'Turn TikTok on (TikTok tab) to change prices from here' : `Change the ${p.label} price in TikTok`}
          onClick={() => { setVal(p.price == null ? '' : String(p.price)); setEdit(p.productId); }}>
          {p.format === 'MAIN' ? 'Price' : p.format} <b>{p.price == null ? 'set price' : dollars(p.price)}</b> ✎
        </button>
      ))}
    </div>
  );
}

function OpenRound({ lv, act, label, subtle }: { lv: any; act: Act; label: string; subtle?: boolean }) {
  const [open, setOpen] = useState(!subtle);
  const [fmt, setFmt] = useState(lv.main ? '3' : lv.suggestion ?? '1-1-1');
  useEffect(() => { if (!lv.main && lv.suggestion) setFmt(lv.suggestion); }, [lv.suggestion, lv.main]);
  if (!open) return <button className="ghost wide" onClick={() => setOpen(true)}>+ {label}</button>;
  return (
    <div className="openround">
      <div className="row">
        <FormatPicker main={lv.main} value={fmt} onChange={setFmt} />
        <button className="primary" onClick={() => act('/api/rounds', { level: lv.level, format: fmt }, `${lv.level} round opened (${fmt}). Tap Restock in TikTok when prices are set.`).then(() => subtle && setOpen(false)).catch(() => {})}>{label}</button>
        {subtle && <button className="ghost" onClick={() => setOpen(false)}>Cancel</button>}
      </div>
      {!lv.main && lv.suggestion && <p className="hint">Suggested from the spots left below: <b>{lv.suggestion}</b></p>}
    </div>
  );
}

function FormatPicker({ main, value, onChange }: { main: boolean; value: string; onChange: (v: string) => void }) {
  const opts = main ? ['1', '2', '3', '4', '5', '6', '7', '8'] : ['1-1-1', '1-1-0', '1-0-0', '1-1-2', '2-1-1', '1-1-1-1', '1-1-1-1-1'];
  return (
    <span className="fmt">
      {main ? 'Winners:' : 'Format:'}
      <select value={opts.includes(value) ? value : '__custom'} onChange={(e) => onChange(e.target.value === '__custom' ? '' : e.target.value)}>
        {opts.map((o) => <option key={o} value={o}>{o}</option>)}
        {!main && <option value="__custom">other…</option>}
      </select>
      {!main && !opts.includes(value) && <input className="small" placeholder="e.g. 2-2-0" value={value} onChange={(e) => onChange(e.target.value)} />}
    </span>
  );
}

function RoundPanel({ r, lv, s, act }: { r: any; lv: any; s: State; act: Act }) {
  const [editFmt, setEditFmt] = useState(false);
  const [fmt, setFmt] = useState(r.format);
  const isNext = r.status === 'next';
  return (
    <div className={`round ${isNext ? 'next' : ''}`}>
      <div className="roundhead">
        <span className="tag">{isNext ? 'NEXT' : 'CURRENT'}</span>
        <b>Round {r.seq}</b>
        {!editFmt ? (
          <button className="link" title="Change format" onClick={() => { setFmt(r.format); setEditFmt(true); }}>{lv.main ? `${r.format} winner${r.format === '1' ? '' : 's'}` : r.format} ✎</button>
        ) : (
          <span>
            <FormatPicker main={lv.main} value={fmt} onChange={setFmt} />
            <button onClick={() => act(`/api/rounds/${r.id}/format`, { format: fmt }, 'Format changed').then(() => setEditFmt(false)).catch(() => {})}>Save</button>
            <button className="ghost" onClick={() => setEditFmt(false)}>×</button>
          </span>
        )}
        <span className={`count ${r.filled === 8 ? 'full' : ''}`}>{r.filled}/8{r.reserved ? ` · ${r.reserved} reserved` : ''}</span>
        {r.filled === 0 && !r.cards.some((c: any) => c.division !== null) && (
          <button className="ghost small" title="Remove this round (only when nobody has bought a spot)" onClick={() => {
            if (confirm(`Remove ${r.level} round ${r.seq}${isNext ? ' (NEXT)' : ''}?\n\nNobody has bought a spot in it. Plucks in it, or made for its winners, are released.${isNext ? '' : ' The NEXT round, if any, becomes current.'}\n\nIf no other ${r.level} round is left open, both ${r.level} listings go to 0 in TikTok.`))
              act(`/api/rounds/${r.id}/remove`, {}, (x) => x.message).catch(() => {});
          }}>Remove round</button>
        )}
      </div>
      <RestockBar r={r} lv={lv} s={s} act={act} />
      <ul className="spots">
        {r.spots.map((sp: any) => <SpotRow key={sp.division} sp={sp} r={r} act={act} autoPull={!!s.tiktok.autoPull && s.tiktok.mode !== 'off'} />)}
      </ul>
      {r.bumped.length > 0 && (
        <div className="bumped">
          {r.bumped.map((b: any) => <BumpedRow key={b.id} b={b} r={r} act={act} />)}
        </div>
      )}
      {!lv.main && <Plucks r={r} s={s} act={act} />}
      {!isNext && <Flips r={r} lv={lv} s={s} act={act} />}
    </div>
  );
}

const clock = (t: string) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Restock in TikTok: 1 in stock for every open spot of the round being sold, 0 for taken ones. */
function RestockBar({ r, lv, s, act }: { r: any; lv: any; s: State; act: Act }) {
  const listings = s.listings.filter((l: any) => l.level === r.level).map((l: any) => l.format as string);
  const [listing, setListing] = useState<string>(r.restock?.listing ?? r.restockListing);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!r.restock) setListing(r.restockListing); }, [r.restockListing, r.restock]);
  const selling = r.status === 'next' || !lv.rounds.some((x: any) => x.status === 'next');
  const open = 8 - r.spots.filter((x: any) => x.claim).length;
  if (!selling) return null;
  const go = async () => {
    setBusy(true);
    try {
      const p = await act(`/api/rounds/${r.id}/restock/preview`, { listing });
      const where = s.tiktok.mode === 'rehearsal' ? 'the PRACTICE shop' : 'TikTok (LIVE)';
      const msg = `Restock ${p.level} round ${p.seq} in ${where}?\n\n`
        + `Put 1 in stock on the ${p.listing === 'MAIN' ? 'Main' : p.listing} listing for:\n${p.open.join(', ') || '(none)'}\n\n`
        + (p.taken.length ? `Keep at 0 (taken or plucked):\n${p.taken.join(', ')}\n\n` : '')
        + (p.others.length ? `The ${p.others.join(' / ')} listing goes to 0 so only one listing sells.\n\n` : '')
        + 'Buyers on the board are not changed.';
      if (!confirm(msg)) return;
      await act(`/api/rounds/${r.id}/restock`, { listing }, (res) => res.message);
    } catch { /* the toast already shows it */ } finally { setBusy(false); }
  };
  const last = r.restock;
  return (
    <div className="restockbar row wrap">
      {listings.length > 1 && (
        <select value={listing} onChange={(e) => setListing(e.target.value)} title="Which TikTok listing sells this round">
          {listings.map((f: string) => <option key={f} value={f}>{f} listing</option>)}
        </select>
      )}
      <button className="restock" disabled={busy || open === 0 || s.tiktok.mode === 'off'} title={s.tiktok.mode === 'off' ? 'Turn TikTok on (TikTok tab) to restock from here' : open === 0 ? 'Every spot is taken' : 'Put 1 in stock for every open spot'}
        onClick={go}>{busy ? 'Restocking…' : `Restock in TikTok (${open} open)`}</button>
      {last && <span className={last.ok ? 'muted' : 'neg'}>{last.ok ? 'Restocked' : 'Restock needs checking'} {clock(last.at)}{last.listing && last.listing !== 'MAIN' ? ` · ${last.listing}` : ''} · {last.stocked} spot{last.stocked === 1 ? '' : 's'}{last.mode === 'rehearsal' ? ' (practice)' : ''}</span>}
    </div>
  );
}

function SpotRow({ sp, r, act, autoPull }: { sp: any; r: any; act: Act; autoPull: boolean }) {
  const c = sp.claim;
  const [menu, setMenu] = useState(false);
  if (!c) return <EmptySpot sp={sp} r={r} act={act} />;
  const kindLabel = c.kind === 'tiktok' ? 'TikTok' : c.kind === 'transfer' ? 'Winner' : c.kind === 'reserved' ? 'Pluck' : c.payment === 'credit' ? `Credit${c.amount ? ' $' + Number(c.amount) : ''}` : c.payment === 'offplatform' ? `Off-platform${c.amount ? ' $' + Number(c.amount) : ''}` : 'Manual';
  return (
    <li className={`spot ${c.kind} ${c.flag ? 'flagged' : ''}`}>
      <span className="div">{sp.name}</span>
      <span className="who" onClick={() => setMenu(!menu)}>{c.kind === 'reserved' ? <i>{c.label}</i> : c.buyer}</span>
      <span className={`kind k-${c.kind}`} onClick={() => setMenu(!menu)} style={{ cursor: 'pointer' }}>{kindLabel}</span>
      {!c.stockDone && autoPull && !c.stockError && <span className="pulling">Pulling…</span>}
      {!c.stockDone && autoPull && c.stockError && <button className="pull bad" title={c.stockError} onClick={() => act(`/api/claims/${c.id}/stock`, { done: true }, 'Marked as pulled by hand')}>Pull FAILED: retrying. Tap if pulled by hand</button>}
      {!c.stockDone && !autoPull && <button className="pull" title="Tap once the stock is removed in Seller Center" onClick={() => act(`/api/claims/${c.id}/stock`, { done: true })}>Pull stock</button>}
      <button className="dots" onClick={() => setMenu(!menu)}>⋯</button>
      {c.flag && <div className="flag">⚠ {c.flag} <button className="link" onClick={() => act(`/api/claims/${c.id}/clear-flag`)}>OK</button></div>}
      {menu && (
        <div className="menu">
          {c.kind === 'manual' && <FixName c={c} act={act} done={() => setMenu(false)} />}
          {c.kind === 'manual' && <PaymentEditor c={c} price={r.price} act={act} done={() => setMenu(false)} />}
          <label>Move to:
            <select defaultValue="" onChange={(e) => e.target.value !== '' && act(`/api/claims/${c.id}/move`, { division: Number(e.target.value) }, 'Moved').then(() => setMenu(false)).catch(() => {})}>
              <option value="">— division —</option>
              {r.spots.filter((x: any) => !x.claim).map((x: any) => <option key={x.division} value={x.division}>{x.name}</option>)}
            </select>
          </label>
          {c.stockDone && c.kind !== 'tiktok' && <button className="ghost" onClick={() => act(`/api/claims/${c.id}/stock`, { done: false })}>Mark stock NOT pulled</button>}
          {(
            <button className="danger" onClick={() => {
              if (confirm(`Remove ${c.kind === 'reserved' ? 'this pluck' : c.buyer} from ${r.level} ${sp.name}?${c.kind === 'tiktok' ? '\n\nThis is a paid TikTok order. Only remove it if it was cancelled or refunded.' : ''}${c.kind === 'transfer' ? '\n\nThis is a winner moved up from the round below. They will lose this spot.' : ''}`))
                act(`/api/claims/${c.id}/remove`, {}, 'Removed. Tap Restock in TikTok if the spot should reopen.').then(() => setMenu(false)).catch(() => {});
            }}>Remove</button>
          )}
          <button className="ghost" onClick={() => setMenu(false)}>Close</button>
        </div>
      )}
    </li>
  );
}

/** Fix a typo in a name typed by hand. Credit paid for the spot moves to the right person. */
function FixName({ c, act, done }: { c: any; act: Act; done: () => void }) {
  const [v, setV] = useState(c.buyer ?? '');
  const save = () => { if (v.trim() && v.trim() !== c.buyer) act(`/api/claims/${c.id}/rename`, { buyer: v }, `Name fixed: ${v.trim()}`).then(done).catch(() => {}); };
  return (
    <span className="payrow-inline fixname">
      Fix name:
      <input list="buyers" autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      <button className="primary" disabled={!v.trim() || v.trim() === c.buyer} onClick={save}>Save name</button>
    </span>
  );
}

function PaymentEditor({ c, price, act, done }: { c: any; price: number | null; act: Act; done: () => void }) {
  const s = useConsoleState();
  const [pay, setPay] = useState(c.payment ?? 'other');
  const [amt, setAmt] = useState(c.amount ? String(Number(c.amount)) : '');
  const cost = amt || (price != null ? String(price) : '');
  const save = () => act(`/api/claims/${c.id}/payment`, { payment: pay, amount: amt || null }, pay === 'credit' ? `Paid with credit${cost ? ` ($${cost} taken from ${c.buyer}'s balance)` : ''}` : 'Payment updated').then(done).catch(() => {});
  return (
    <span className="payrow-inline">
      Paid with:
      <select value={pay} onChange={(e) => setPay(e.target.value)}>
        <option value="other">Manual</option>
        <option value="credit">Credit</option>
        <option value="offplatform">Off-platform</option>
      </select>
      {pay !== 'other' && <input className="small" inputMode="decimal" placeholder={price != null ? `$${price}` : '$'} title={price != null ? `Leave blank for the listing price ($${price})` : 'No listing price saved for this level: type the amount, or set prices in Settings'} value={amt} onChange={(e) => setAmt(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />}
      <button className="primary" onClick={save}>Save</button>
      {pay === 'credit' && s && <CreditCheck s={s} name={c.buyer ?? ''} />}
    </span>
  );
}

function EmptySpot({ sp, r, act }: { sp: any; r: any; act: Act }) {
  const s = useConsoleState();
  const [name, setName] = useState('');
  const [pay, setPay] = useState('other');
  const [amt, setAmt] = useState('');
  const price: number | null = r.price ?? null;
  const submit = () => {
    if (!name.trim()) return;
    act('/api/claims', { roundId: r.id, division: sp.division, buyer: name, payment: pay, amount: amt || null }, `${name} → ${r.level} ${sp.name}. Pull the stock!`)
      .then(() => { setName(''); setAmt(''); }).catch(() => {});
  };
  return (
    <li className="spot empty">
      <span className="div">{sp.name}</span>
      <input className="who-in" list="buyers" autoComplete="off" placeholder="open — type buyer, Enter" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      {name && (
        <span className="payrow">
          <select value={pay} onChange={(e) => setPay(e.target.value)}>
            <option value="other">Manual</option>
            <option value="credit">Credit</option>
            <option value="offplatform">Off-platform</option>
          </select>
          {pay !== 'other' && <input className="small" inputMode="decimal" placeholder={price != null ? `$${price}` : '$'} title={price != null ? `Leave blank for the listing price ($${price})` : 'No listing price saved for this level: type the amount, or set prices in Settings'} value={amt} onChange={(e) => setAmt(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />}
          <button className="primary" onClick={submit}>Add</button>
          {pay === 'credit' && <CreditCheck s={s} name={name} onPick={setName} />}
        </span>
      )}
    </li>
  );
}

function BumpedRow({ b, r, act }: { b: any; r: any; act: Act }) {
  return (
    <div className="flag">
      ⚠ {b.buyer ?? 'A pluck'} has no spot: {b.flag}
      <select defaultValue="" onChange={(e) => e.target.value !== '' && act(`/api/claims/${b.id}/move`, { division: Number(e.target.value) }, 'Placed')}>
        <option value="">Put in…</option>
        {r.spots.filter((x: any) => !x.claim).map((x: any) => <option key={x.division} value={x.division}>{x.name}</option>)}
      </select>
      <button className="danger" onClick={() => confirm('Remove this entry?') && act(`/api/claims/${b.id}/remove`, { reason: 'bumped, removed' })}>Remove</button>
    </div>
  );
}

function Plucks({ r, s, act }: { r: any; s: State; act: Act }) {
  const [picking, setPicking] = useState(false);
  const needed = r.awardsNeeded;
  const targets = useMemo(() => {
    const lvIdx = s.levels.indexOf(r.level);
    return s.view.slice(lvIdx + 1).filter((l: any) => !(r.level === 'L2' && l.level !== 'L1')).flatMap((l: any) => l.rounds);
  }, [s, r]);
  if (!targets.length && !r.plucks.length) return null;
  return (
    <div className="plucks">
      <div className="row">
        <b>Plucks for these winners</b>
        <span className={r.plucks.length < needed ? 'warn' : 'ok'}>{r.plucks.length}/{needed}</span>
        {r.plucks.length < needed && <button onClick={() => setPicking(!picking)}>{picking ? 'Done' : '+ Pluck a division'}</button>}
      </div>
      <div className="chips">
        {r.plucks.map((p: any) => (
          <span key={p.claimId} className="chip">{p.level}{p.round === 'next' ? ' next' : ''} {p.name}
            <button className="x" title="Release this pluck" onClick={() => confirm(`Release the pluck on ${p.level} ${p.name}? Tap Restock in TikTok if it should be sold.`) && act(`/api/claims/${p.claimId}/remove`, { reason: 'pluck released' })}>×</button>
          </span>
        ))}
      </div>
      {picking && (
        <div className="picker">
          {targets.map((t: any) => (
            <div key={t.id}>
              <div className="muted">{t.level} round {t.seq}{t.status === 'next' ? ' (next)' : ''}</div>
              <div className="grid4">
                {t.spots.map((sp: any) => (
                  <button key={sp.division} disabled={!!sp.claim} className={sp.claim ? 'taken' : ''}
                    onClick={() => act('/api/plucks', { sourceRoundId: r.id, targetRoundId: t.id, division: sp.division }, `Plucked ${t.level} ${sp.name}. Pull its stock!`).catch(() => {})}>
                    {sp.name}{sp.claim ? <small>{sp.claim.kind === 'reserved' ? 'reserved' : sp.claim.buyer}</small> : null}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Flips({ r, lv, s, act }: { r: any; lv: any; s: State; act: Act }) {
  const cardsNeeded = r.cardsNeeded;
  const ready = r.filled === 8;
  const [show, setShow] = useState(false);
  if (!ready && !show) return <button className="ghost wide" onClick={() => setShow(true)}>Flips (open when the round is full)</button>;
  const finish = () => {
    const picks = lv.main ? r.cards.filter((c: any) => c.team).length : 0;
    if (!confirm(lv.main ? `Finish Main? Credits will be added for the winners.${picks ? `\n\n${picks === 1 ? 'The team picked' : `The ${picks} teams picked`} on the cards will be given out, paid with that credit.` : ''}` : 'Finish this round and move the winners to their plucked spots?')) return;
    act(`/api/rounds/${r.id}/complete`, {}, 'Round finished. Winners moved.').catch(() => {});
  };
  return (
    <div className="flips">
      <b>Flips</b>
      {Array.from({ length: cardsNeeded }, (_, i) => {
        const card = r.cards.find((c: any) => c.cardNo === i + 1);
        return <CardRow key={i} no={i + 1} card={card} r={r} lv={lv} s={s} act={act} awards={lv.main ? 0 : r.cardAwards[i]} />;
      })}
      <button className="primary wide" onClick={finish}>{lv.main ? 'Finish Main' : 'Finish round & move winners'}</button>
    </div>
  );
}

function CardRow({ no, card, r, lv, s, act, awards }: { no: number; card: any; r: any; lv: any; s: State; act: Act; awards: number }) {
  const [credit, setCredit] = useState(card?.credit ?? '');
  useEffect(() => { setCredit(card?.credit ?? ''); }, [card?.credit]);
  const setDiv = (v: string) => act('/api/cards', { roundId: r.id, cardNo: no, division: v === '' ? null : Number(v), credit: card?.credit ?? null }).catch(() => {});
  const used = new Set(r.cards.filter((c: any) => c.cardNo !== no).flatMap((c: any) => c.destinations));
  const dests: number[] = card?.destinations ?? [];
  const setDest = (idx: number, v: string) => {
    const list = [...dests];
    if (v === '') list.splice(idx, 1); else list[idx] = Number(v);
    act(`/api/cards/${card.id}/destinations`, { claimIds: list.filter((x) => !Number.isNaN(x)) }).catch(() => {});
  };
  return (
    <div className="card">
      <span>Card {no}{awards > 1 ? ` (${awards} spots)` : ''}:</span>
      <select value={card?.division ?? ''} onChange={(e) => setDiv(e.target.value)}>
        <option value="">— flipped division —</option>
        {DIVS.map((d, i) => <option key={d} value={i}>{d}</option>)}
      </select>
      {card?.division != null && <b className="winner">{card.winner ?? '(no buyer)'}</b>}
      {lv.main && card?.division != null && (
        <span>credit $<input className="small" inputMode="decimal" value={credit} onChange={(e) => setCredit(e.target.value)}
          onBlur={() => act('/api/cards', { roundId: r.id, cardNo: no, division: card.division, credit: credit === '' ? null : credit }).catch(() => {})} /></span>
      )}
      {lv.main && card?.division != null && <MainPrize no={no} card={card} r={r} s={s} credit={credit} act={act} />}
      {!lv.main && card?.division != null && Array.from({ length: awards }, (_, i) => (
        <select key={i} value={dests[i] ?? ''} onChange={(e) => setDest(i, e.target.value)}>
          <option value="">→ destination</option>
          {r.plucks.filter((p: any) => !used.has(p.claimId) && (dests[i] === p.claimId || !dests.includes(p.claimId))).map((p: any) => (
            <option key={p.claimId} value={p.claimId}>{p.level}{p.round === 'next' ? ' next' : ''} {p.name}</option>
          ))}
        </select>
      ))}
    </div>
  );
}

/**
 * A Main winner keeps the credit, or takes one of the open teams on the Teams board instead.
 * The team is given out (paid with the credit) when Main is finished.
 */
function MainPrize({ no, card, r, s, credit, act }: { no: number; card: any; r: any; s: State; credit: any; act: Act }) {
  const open: any[] | null = s.openTeams;
  const picked = card.team ? (open ?? []).find((t) => t.abbr === card.team) ?? { abbr: card.team, name: card.team, price: null } : null;
  if (!open && !picked) return null; // no team break tonight: credit only
  const elsewhere = new Set(r.cards.filter((c: any) => c.cardNo !== no && c.team).map((c: any) => c.team));
  const choices = (open ?? []).filter((t) => !elsewhere.has(t.abbr) || t.abbr === card.team);
  if (picked && !choices.some((t) => t.abbr === picked.abbr)) choices.unshift(picked);
  const pick = (v: string) => act('/api/cards', { roundId: r.id, cardNo: no, division: card.division, credit: credit === '' ? null : credit, team: v },
    v ? `Card ${no}: takes the ${choices.find((t) => t.abbr === v)?.name ?? v} when Main is finished` : `Card ${no}: keeps the credit`).catch(() => {});
  // Preview: this card's credit plus what the winner already has, against the team price.
  const had = card.winner ? Number(s.credits.find((c: any) => c.buyer_key === keyOf(card.winner))?.balance ?? 0) : 0;
  const pot = Number(credit || 0) + had;
  const price = picked?.price;
  return (
    <span className="mainprize">
      takes
      <select value={card.team ?? ''} onChange={(e) => pick(e.target.value)}>
        <option value="">Credit</option>
        {choices.map((t) => <option key={t.abbr} value={t.abbr}>{t.name}{t.price != null ? ` ($${t.price})` : ''}</option>)}
      </select>
      {picked && price != null && (pot >= price
        ? <small className="okc">{pot > price ? `$${(pot - price).toFixed(2)} credit left` : 'covered'}</small>
        : <small className="neg">owes ${(price - pot).toFixed(2)}</small>)}
    </span>
  );
}

// ---------------------------------------------------------------- alerts
function Alerts({ s, act }: { s: State; act: Act }) {
  const rounds = s.view.flatMap((l: any) => l.rounds);
  return (
    <div className="panel">
      <h2>Alerts</h2>
      {s.alerts.length === 0 && <p className="muted">Nothing needs attention.</p>}
      {s.alerts.map((a: any) => (
        <div key={a.id} className={`alert k-${a.kind}`}>
          <div>{a.message}</div>
          <div className="row">
            <small className="muted">{new Date(a.created_at).toLocaleTimeString()}</small>
            {a.order_id && ['unplaced', 'conflict', 'review'].includes(a.kind) && <PlaceOrder a={a} rounds={rounds} act={act} />}
            <button onClick={() => act(`/api/alerts/${a.id}/resolve`)}>Done</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function PlaceOrder({ a, rounds, act }: { a: any; rounds: any[]; act: Act }) {
  const [rid, setRid] = useState('');
  const round = rounds.find((x) => String(x.id) === rid);
  return (
    <span>
      Place in:
      <select value={rid} onChange={(e) => setRid(e.target.value)}>
        <option value="">round…</option>
        {rounds.map((x) => <option key={x.id} value={x.id}>{x.level} round {x.seq}{x.status === 'next' ? ' (next)' : ''}</option>)}
      </select>
      {round && (
        <select defaultValue="" onChange={(e) => e.target.value !== '' && act('/api/orders/place', { orderId: a.order_id, lineId: a.line_id, roundId: round.id, division: Number(e.target.value) }, 'Placed').catch(() => {})}>
          <option value="">division…</option>
          {round.spots.filter((x: any) => !x.claim).map((x: any) => <option key={x.division} value={x.division}>{x.name}</option>)}
        </select>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- credit
function Credit({ s, act }: { s: State; act: Act }) {
  const [buyer, setBuyer] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('main_win');
  const [note, setNote] = useState('');
  const [hist, setHist] = useState<any[] | null>(null);
  const [q, setQ] = useState('');
  const [clearText, setClearText] = useState('');
  const openTotal = s.credits.reduce((n: number, c: any) => n + Number(c.balance), 0);
  const clearAll = () => act('/api/credit/clear-all', { confirm: clearText }, 'All credit cleared. Everyone starts at $0.').then(() => { setClearText(''); setHist(null); }).catch(() => {});
  const go = (direction: 'add' | 'spend') => act('/api/credit', { buyer, amount, direction, reason, note }, direction === 'add' ? 'Credit added' : 'Credit spent').then(() => { setAmount(''); setNote(''); if (hist) showHist(buyer); }).catch(() => {});
  const showHist = (b: string) => { setBuyer(b); api(`/api/credit/history?buyer=${encodeURIComponent(b)}`).then(setHist); };
  const list = s.credits.filter((c: any) => !q || c.buyer_key.includes(q.toLowerCase()));
  return (
    <div className="panel">
      <h2>Credit</h2>
      <p className="hint">Main wins add credit automatically when you finish Main. Spots bought with "Credit" on the board subtract it automatically.</p>
      <div className="row wrap">
        <input placeholder="Buyer" list="buyers" autoComplete="off" value={buyer} onChange={(e) => setBuyer(e.target.value)} />
        <input className="small" inputMode="decimal" placeholder="$" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <select value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="main_win">Main win</option>
          <option value="helmet_buyback">Helmet buyback</option>
          <option value="adjustment">Adjustment</option>
        </select>
        <input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="primary" onClick={() => go('add')}>Add credit</button>
        <button onClick={() => go('spend')}>Spend credit</button>
      </div>
      <h3>Balances</h3>
      <input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      <table className="tbl">
        <tbody>
          {list.map((c: any) => (
            <tr key={c.buyer_key} onClick={() => showHist(c.buyer)}>
              <td>{c.buyer}</td><td className={Number(c.balance) < 0 ? 'neg' : ''}>${Number(c.balance).toFixed(2)}</td><td className="muted">{ago(c.last)}</td>
            </tr>
          ))}
          {list.length === 0 && <tr><td className="muted">No open balances.</td></tr>}
        </tbody>
      </table>
      {s.credits.length > 0 && (
        <div className="bcard clearcredit">
          <b>Start over at the end of the night</b>
          <p className="hint">Sets {s.credits.length === 1 ? 'the 1 balance' : `all ${s.credits.length} balances`} above (total ${openTotal.toFixed(2)}) to $0. Check that nobody still has credit they will use. Nothing is erased: each person's history shows a "cleared" line with the amount they had.</p>
          <div className="row wrap">
            <input placeholder="Type CLEAR" value={clearText} onChange={(e) => setClearText(e.target.value)} style={{ width: 120 }} />
            <button className="danger" disabled={clearText !== 'CLEAR'} onClick={clearAll}>Clear all credit</button>
          </div>
        </div>
      )}
      {hist && (
        <>
          <h3>History: {buyer}</h3>
          <table className="tbl">
            <tbody>
              {hist.map((h) => <tr key={h.id}><td>{new Date(h.created_at).toLocaleString()}</td><td>{Number(h.amount) > 0 ? '+' : ''}{Number(h.amount).toFixed(2)}</td><td>{h.reason.replace('_', ' ')}</td><td className="muted">{h.note}</td></tr>)}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- TikTok + rehearsal
/** Instant order alerts: TikTok's order webhook pointed at this server, so buyers show up without waiting for the next check. */
function WebhookSetup({ s, act }: { s: State; act: Act }) {
  const target = s.liveConfigured ? 'live' : 'rehearsal';
  const [st, setSt] = useState<{ ours: string; current: string | null; pointsHere: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/api/tiktok/webhook-status?target=${target}`).then((r) => { setSt(r); setErr(null); }).catch((e) => setErr(e.message));
  }, [target]);
  const register = () => {
    if (!confirm(`Send TikTok's order alerts to this control center?\n\nThe old Worker / Apps Script stops getting them. Checking every 1.5 s keeps running as a backup.`)) return;
    setBusy(true);
    act('/api/tiktok/webhook-register', { target }, (r) => (r.pointsHere ? 'TikTok order alerts now come here' : 'TikTok did not confirm the change'))
      .then((r) => setSt(r)).catch(() => {}).finally(() => setBusy(false));
  };
  return (
    <>
      <h3>Instant order alerts{target === 'rehearsal' ? ' (practice shop)' : ''}</h3>
      <p className="hint">TikTok can tell the control center the moment an order is paid, so buyers land on the board without waiting for the next check.</p>
      <table className="tbl small webhook-status"><tbody>
        <tr><td>TikTok sends order alerts to</td><td className={st?.pointsHere ? 'okc' : ''}>{err ? <span className="neg">{err}</span> : !st ? 'checking…' : st.pointsHere ? '✓ this control center' : st.current ?? 'nowhere yet'}</td></tr>
      </tbody></table>
      {st && !st.pointsHere && <div className="row"><button className="primary" disabled={busy} onClick={register}>{busy ? 'Setting up…' : 'Send TikTok order alerts here'}</button></div>}
    </>
  );
}

function TikTokTab({ s, act }: { s: State; act: Act }) {
  const tk = s.tiktok;
  const [check, setCheck] = useState<any[] | null>(null);
  const [checking, setChecking] = useState(false);
  const runCheck = (target: string) => { setChecking(true); act('/api/tiktok/check', { target }).then((r) => setCheck(r.results)).catch(() => {}).finally(() => setChecking(false)); };
  return (
    <div className="panel">
      <h2>TikTok auto-fill</h2>
      <p className="hint">Auto-fill only <b>reads</b> paid TikTok orders and puts buyers on the board. It never changes stock or listings: keep pulling and restocking in Seller Center.</p>
      <div className="row wrap">
        <button className={tk.mode === 'off' ? 'on' : ''} onClick={() => act('/api/tiktok/mode', { mode: 'off' }, 'Auto-fill off')}>Off</button>
        <button className={tk.mode === 'rehearsal' ? 'on' : ''} onClick={() => confirm('Switch to REHEARSAL? Orders come from the practice shop, not TikTok.') && act('/api/tiktok/mode', { mode: 'rehearsal' }, 'Rehearsal mode on')}>Rehearsal (practice shop)</button>
        <button className={tk.mode === 'live' ? 'on primary' : 'primary'} disabled={!s.liveConfigured} onClick={() => confirm('Switch to LIVE? Paid TikTok orders from now on will fill the board.') && act('/api/tiktok/mode', { mode: 'live' }, 'LIVE auto-fill on')}>Live (real TikTok)</button>
        {!s.liveConfigured && <span className="muted">Live needs the TikTok settings on the server (setup steps).</span>}
      </div>
      <h3>Automatic stock pull</h3>
      <p className="hint">When ON, every manual buyer and pluck sets that division's stock to <b>0</b> in TikTok within about a second (both the 1-1-1 and 1-1-0 listing of that level). It never adds stock: restocking stays in Seller Center.</p>
      <div className="row wrap">
        <button className={tk.autoPull ? 'on primary' : ''} onClick={() => act('/api/tiktok/auto-pull', { on: !tk.autoPull }, tk.autoPull ? 'Automatic pull OFF' : 'Automatic pull ON')}>{tk.autoPull ? 'Auto-pull is ON (tap to turn off)' : 'Auto-pull is OFF (tap to turn on)'}</button>
        <button onClick={() => act('/api/tiktok/test-write', { target: tk.mode === 'rehearsal' ? 'rehearsal' : 'live' }).then((r) => alert(r.message)).catch(() => {})}>Safe stock-write test</button>
      </div>
      <table className="tbl small">
        <tbody>
          <tr><td>Mode</td><td>{tk.mode.toUpperCase()}</td></tr>
          <tr><td>Placing orders paid since</td><td>{tk.watchSince ? new Date(tk.watchSince).toLocaleString() : '—'}</td></tr>
          <tr><td>Last successful check</td><td>{ago(tk.lastOkAt)}</td></tr>
          <tr><td>Paid → on the board (last 12 h)</td><td>{tk.lag ? `about ${tk.lag.medianSec} s typical, ${tk.lag.worstSec} s slowest (${tk.lag.count} buyers)` : 'no TikTok buyers yet'}</td></tr>
          <tr><td>Last problem</td><td className={tk.lastError ? 'neg' : ''}>{tk.lastError ? `${tk.lastError} (${ago(tk.lastErrorAt)})` : 'none'}</td></tr>
        </tbody>
      </table>
      <div className="row">
        <button disabled={checking} onClick={() => runCheck(tk.mode === 'live' || (tk.mode === 'off' && s.liveConfigured) ? 'live' : 'rehearsal')}>{checking ? 'Checking…' : 'Check listings & SKUs (read-only)'}</button>
      </div>
      {check && (
        <table className="tbl small"><tbody>
          {check.map((c) => <tr key={c.listing}><td>{c.listing}</td><td className={c.ok ? 'okc' : 'neg'}>{c.ok ? '✓ all 8 divisions match' : c.problems.join('; ')}</td></tr>)}
        </tbody></table>
      )}
      <WebhookSetup s={s} act={act} />
      {tk.mode === 'rehearsal' && <Rehearsal s={s} act={act} />}
      <h3>Recent TikTok orders</h3>
      <table className="tbl small">
        <tbody>
          {s.orders.map((o: any) => (
            <tr key={o.order_id + o.line_id}><td>{new Date(o.last_seen).toLocaleTimeString()}</td><td>{o.buyer}</td><td>{o.order_status}</td><td>{o.result.replace(/_/g, ' ')}</td><td className="muted">{o.detail}</td></tr>
          ))}
          {s.orders.length === 0 && <tr><td className="muted">No suppy orders seen yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function Rehearsal({ s, act }: { s: State; act: Act }) {
  const [level, setLevel] = useState(s.levels[0]);
  const [format, setFormat] = useState('1-1-1');
  const [division, setDivision] = useState(0);
  const [buyer, setBuyer] = useState('');
  const [orders, setOrders] = useState<any[]>([]);
  const refresh = () => api('/api/rehearsal/orders').then(setOrders).catch(() => {});
  useEffect(() => { refresh(); }, []);
  const fmts = s.listings.filter((l: any) => l.level === level).map((l: any) => l.format);
  const buy = (paid: boolean) => act('/api/rehearsal/order', { level, format: fmts.includes(format) ? format : fmts[0], division, buyer: buyer || `Fan${Math.floor(Math.random() * 900 + 100)}`, paid }, paid ? 'Practice order paid: watch it appear on the board' : 'Practice order created (unpaid)').then(() => { setBuyer(''); refresh(); }).catch(() => {});
  return (
    <div className="rehearsal">
      <h3>Practice shop</h3>
      <div className="row wrap">
        <select value={level} onChange={(e) => setLevel(e.target.value)}>{s.levels.map((l: string) => <option key={l}>{l}</option>)}</select>
        <select value={format} onChange={(e) => setFormat(e.target.value)}>{fmts.map((f: string) => <option key={f}>{f}</option>)}</select>
        <select value={division} onChange={(e) => setDivision(Number(e.target.value))}>{DIVS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
        <input placeholder="Buyer name (random if empty)" value={buyer} onChange={(e) => setBuyer(e.target.value)} />
        <button className="primary" onClick={() => buy(true)}>Buy (paid)</button>
        <button onClick={() => buy(false)}>Buy (unpaid)</button>
        <button onClick={() => act('/api/rehearsal/fault', { failNext: 5 }, 'Next 5 TikTok checks will fail')}>Simulate TikTok outage</button>
      </div>
      <table className="tbl small"><tbody>
        {orders.map((o) => (
          <tr key={o.id}><td>{o.buyer}</td><td>{o.status}</td>
            <td>{o.status === 'UNPAID' && <button onClick={() => act('/api/rehearsal/pay', { orderId: o.id }).then(refresh)}>Pay</button>}
              {o.status !== 'CANCELLED' && <button onClick={() => act('/api/rehearsal/cancel', { orderId: o.id }).then(refresh)}>Cancel</button>}</td></tr>
        ))}
      </tbody></table>
    </div>
  );
}

// ---------------------------------------------------------------- settings
function Settings({ s, act }: { s: State; act: Act }) {
  const [confirmText, setConfirmText] = useState('');
  const base = `${location.origin}/display/${s.displayToken}`;
  const links = [['Breaker screen (all levels)', base], ...s.levels.map((l: string) => [`${l} only`, `${base}?level=${l}`])];
  return (
    <div className="panel">
      <h2>Display screens</h2>
      <p className="hint">Read-only. Open on the breaker's screen or add as an OBS / LIVE Studio browser source. Anyone with the link can view it.</p>
      {links.map(([label, url]) => (
        <div key={url} className="row"><span className="lbl">{label}</span><a href={url} target="_blank" rel="noreferrer">open</a><button onClick={() => navigator.clipboard.writeText(url)}>Copy link</button></div>
      ))}
      <h3>Suppy overlay for your stream</h3>
      <p className="hint">A see-through strip with the 8 divisions of the level you're selling, for an OBS / TikTok LIVE Studio browser source. It follows the level being sold by itself. Pin a level below to hold it there. When someone buys a spot, their name flashes across the strip and drops into it (add ?flash=0 to the link, or &amp;flash=0 on the slim one, to turn name flashes off).</p>
      {[['Who has what (teams / divisions)', `${location.origin}/overlay/who/${s.displayToken}`], ['Suppy overlay', `${location.origin}/overlay/suppy/${s.displayToken}`], ['Suppy overlay (slim)', `${location.origin}/overlay/suppy/${s.displayToken}?style=slim`]].map(([label, url]) => (
        <div key={url} className="row"><span className="lbl">{label}</span><a href={url} target="_blank" rel="noreferrer">open</a><button onClick={() => navigator.clipboard.writeText(url)}>Copy link</button></div>
      ))}
      <div className="row wrap suppypin">
        <span className="lbl">Overlay shows</span>
        <button className={!s.suppyPin ? 'on' : ''} onClick={() => act('/api/suppy-overlay/pin', { level: null }, 'Overlay follows the level being sold')}>Follow the action</button>
        {s.levels.map((l: string, i: number) => <button key={l} className={s.suppyPin === l ? 'on' : ''} onClick={() => act('/api/suppy-overlay/pin', { level: l }, `Overlay pinned to ${l}`)}>Pin {i === s.levels.length - 1 ? `${l} (Main)` : l}</button>)}
      </div>
      <SuppyPrices s={s} act={act} />
      <h2>Levels</h2>
      <p className="hint">Change only when every round is finished or cleared.</p>
      <div className="row">
        {[['L3', 'L2', 'L1'], ['L2', 'L1'], ['L1']].map((l) => (
          <button key={l.join()} className={s.levels.join() === l.join() ? 'on' : ''} onClick={() => act('/api/levels', { levels: l }, 'Levels updated')}>{l.length} level{l.length > 1 ? 's' : ''} ({l.join(' → ')})</button>
        ))}
      </div>
      <h2>End of night</h2>
      <p className="hint">Clear all archives every open round and releases plucks. History and credit are kept. It does not change TikTok stock.</p>
      <div className="row">
        <input placeholder='Type CLEAR' value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
        <button className="danger" disabled={confirmText !== 'CLEAR'} onClick={() => act('/api/clear-all', { confirm: 'CLEAR' }, 'All rounds cleared').then(() => setConfirmText('')).catch(() => {})}>Clear all</button>
      </div>
    </div>
  );
}

/** Spot price of each suppy listing: off-platform and credit spots use it unless another amount is typed. */
function SuppyPrices({ s, act }: { s: State; act: Act }) {
  const saved = Object.fromEntries((s.suppyPrices ?? []).map((p: any) => [p.productId, p.price == null ? '' : String(p.price)]));
  const savedKey = JSON.stringify(saved);
  const [vals, setVals] = useState<Record<string, string>>(saved);
  const [note, setNote] = useState<string[]>([]);
  useEffect(() => { setVals(JSON.parse(savedKey)); }, [savedKey]);
  const read = () => act('/api/suppy-prices/read', {}).then((r: any) => {
    setVals((v) => ({ ...v, ...Object.fromEntries(Object.entries(r.prices).map(([k, x]) => [k, String(x)])) }));
    setNote(r.problems.length ? r.problems : ['Prices read from TikTok. Check them, then tap Save prices.']);
  }).catch(() => {});
  // Live: TikTok is the price list. The server re-reads it every 30 s, so there is nothing to read or save by hand.
  if (s.tiktok.mode === 'live') return (
    <>
      <h2>Suppy spot prices</h2>
      <p className="hint">These follow TikTok by themselves, within about 30 seconds of a change here or in Seller Center. Off-platform and credit spots use them automatically. Tap a price to change it in TikTok.</p>
      <div className="liveprices">
        {[...new Set<string>((s.suppyPrices ?? []).map((p: any) => p.level))].map((l) => (
          <div key={l} className="row"><b>{l === 'L1' ? 'L1 Main' : l}</b><LevelPrices level={l} s={s} act={act} /></div>
        ))}
      </div>
      {(s.suppyPriceNotes ?? []).map((n: string) => <p key={n} className="hint">⚠ {n}</p>)}
    </>
  );
  return (
    <>
      <h2>Suppy spot prices</h2>
      <p className="hint">Off-platform and credit spots use the listing price automatically (credit is taken at this price). Type an amount on a spot only when it sold for something else. When TikTok is Live, these follow the TikTok prices by themselves.</p>
      {(s.suppyPrices ?? []).map((p: any) => (
        <div key={p.productId} className="row"><span className="lbl">{p.label}</span>
          <input className="small" inputMode="decimal" placeholder="$" value={vals[p.productId] ?? ''} onChange={(e) => setVals({ ...vals, [p.productId]: e.target.value })} />
        </div>
      ))}
      <div className="row">
        <button onClick={read}>Read prices from TikTok</button>
        <button className="primary" onClick={() => act('/api/suppy-prices', { prices: vals }, 'Spot prices saved').then(() => setNote([])).catch(() => {})}>Save prices</button>
      </div>
      {note.map((n) => <p key={n} className="hint">{n}</p>)}
    </>
  );
}
