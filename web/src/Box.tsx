import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { parseHits, serializeHits, isBlackBag, Hit } from '../../src/hits';
import { HitChips } from './HitChip';
import { CreditCheck } from './Names';
import { shuffleEntries } from '../../src/wheel';

type Act = (path: string, body?: unknown, ok?: string | ((r: any) => string)) => Promise<any>;
const money = (n: number | null | undefined) => (n === null || n === undefined ? '' : `$${Number(n).toFixed(Number(n) % 1 ? 2 : 0)}`);
const DIVS = ['AFC East', 'AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West'];

// ---------------------------------------------------------------- Teams tab
type Kind = 'teams' | 'divisions';
/** One board: Teams (multi-box pick-your-team) or Divisionals (divisional helmet breaks). */
export function TeamsTab({ s, box, act, kind = 'teams' }: { s: any; box: any; act: Act; kind?: Kind }) {
  const target = s.tiktok.mode === 'rehearsal' ? 'rehearsal' : s.liveConfigured ? 'live' : 'rehearsal';
  const [confirmText, setConfirmText] = useState('');
  const teams = kind === 'teams';
  const items: any[] = teams ? box.teams : box.div.items;
  const listing = teams ? box.listing : box.div.listing;
  const overlay = teams ? box.overlay : box.div.overlay;
  const owned = items.filter((t: any) => t.sale).length;
  const autoPull = s.tiktok.autoPull && listing && listing.mode === s.tiktok.mode;
  const panel = (
    <div className="panel">
      <h2>{teams ? 'Box break teams' : 'Divisional helmet break'} <span className="muted">({owned} of {items.length} taken)</span></h2>
      {!teams && <p className="hint">Divisional spots earn no giveaway entries. Main credit can be used here ("Bought: credit").</p>}
      <BreakRun runs={box.runs} act={act} kind={kind} />
      <div className="row wrap rostertoggle">
        {s.rosterShow === kind
          ? <button className="danger" onClick={() => act('/api/roster-overlay', { show: null }, 'Who-has-what hidden from stream').catch(() => {})}>Hide who-has-what from stream</button>
          : <button className="primary" onClick={() => act('/api/roster-overlay', { show: kind }, 'Who-has-what is on stream').catch(() => {})}>Show who-has-what on stream</button>}
        {s.rosterShow === kind && <span className="okc">ON STREAM now</span>}
        {s.rosterShow && s.rosterShow !== kind && <span className="muted">(the {s.rosterShow === 'teams' ? 'Teams' : 'Divisionals'} one is on stream now)</span>}
        <button className="ghost" onClick={() => navigator.clipboard.writeText(`${location.origin}/overlay/who/${s.displayToken}`)}>Copy stream link</button>
      </div>
      {(teams ? box.prev : box.div.prev) && <LastBreak prev={teams ? box.prev : box.div.prev} act={act} kind={kind} runs={box.runs} />}
      <ListingCard listing={listing} act={act} target={target} kind={kind} />
      {!teams && <BoardRestock s={s} listing={listing} items={items} last={box.div.restock} act={act} kind={kind} />}
      <OverlayCard o={overlay} act={act} kind={kind} />
      {teams ? (
        <div className="teamgrid">
          {DIVS.map((d) => (
            <div key={d} className="teamdiv">
              <h3>{d}</h3>
              {items.filter((t: any) => t.division === d).map((t: any) => <TeamRow key={t.abbr} t={t} s={s} act={act} autoPull={autoPull} kind={kind} />)}
            </div>
          ))}
        </div>
      ) : (
        <div className="teamgrid">
          {['AFC', 'NFC'].map((conf) => (
            <div key={conf} className="teamdiv">
              <h3>{conf}</h3>
              {items.filter((t: any) => t.name.startsWith(conf)).map((t: any) => <TeamRow key={t.abbr} t={t} s={s} act={act} autoPull={autoPull} kind={kind} />)}
            </div>
          ))}
        </div>
      )}
      <HitsCard items={items} act={act} kind={kind} runs={box.runs} />
      {s.tiktok.mode === 'rehearsal' && <PracticeTeamOrder items={items} act={act} kind={kind} />}
      <h3>After the break</h3>
      <div className="row wrap">
        <a className="btn" href={teams ? '/api/export/teams.csv' : '/api/export/divisionals.csv'}>Download {teams ? 'team' : 'division'} list (spreadsheet)</a>
        <input placeholder="Type NEW" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} style={{ width: 110 }} />
        <button className="danger" disabled={confirmText !== 'NEW'} onClick={() => act('/api/box/new-break', { confirm: 'NEW', kind }, teams ? 'Board emptied for the next box break. Giveaway entries keep counting.' : 'Divisional board emptied for the next break.').then(() => setConfirmText('')).catch(() => {})}>Start next {teams ? 'box' : 'divisional'} break (empty the board)</button>
      </div>
      <p className="hint">Starting the next break keeps tonight's owners in history{teams ? ' and in the giveaway count' : ''}, and keeps them at the top of this tab as the last break, so you can keep typing their hits and make their hits card while the next break sells. {teams ? 'It does not restock anything in TikTok.' : 'Then tap Restock in TikTok above to put the divisions back on sale.'}</p>
    </div>
  );
  return teams ? <div className="withleft">{panel}<TeamsLeft items={items} /></div> : panel;
}

/** Right side of the Teams tab: every team nobody holds yet, highest price first, and what they add up to. */
function TeamsLeft({ items }: { items: any[] }) {
  const left = items.filter((t: any) => !t.sale).sort((a: any, b: any) => (b.price ?? -1) - (a.price ?? -1) || a.name.localeCompare(b.name));
  const priced = left.filter((t: any) => t.price !== null);
  const total = priced.reduce((sum: number, t: any) => sum + Number(t.price), 0);
  const unpriced = left.length - priced.length;
  return (
    <aside className="teamsleft">
      <div className="tl-head">
        <h3>Teams left <span className="muted">({left.length})</span></h3>
        {left.length > 0 && <div className="tl-total"><span>Total</span><b>{priced.length ? money(total) : 'no prices'}</b></div>}
        {priced.length > 0 && unpriced > 0 && <p className="hint warn">{unpriced} without a price, not in the total</p>}
      </div>
      {left.length === 0 ? <p className="ok">All teams are taken.</p> : (
        <ul>{left.map((t: any) => <li key={t.abbr}><span>{t.name}</span><b>{t.price === null ? '–' : money(t.price)}</b></li>)}</ul>
      )}
    </aside>
  );
}

/** Restock in TikTok: 1 in stock for every division nobody holds, 0 for taken ones. */
function BoardRestock({ s, listing, items, last, act, kind }: { s: any; listing: any; items: any[]; last: any; act: Act; kind: Kind }) {
  const [busy, setBusy] = useState(false);
  if (!listing) return null;
  const inListing = items.filter((t: any) => t.inListing);
  const open = inListing.filter((t: any) => !t.sale);
  const taken = inListing.filter((t: any) => t.sale);
  const wrongMode = s.tiktok.mode !== 'off' && listing.mode !== s.tiktok.mode;
  const go = async () => {
    const where = s.tiktok.mode === 'rehearsal' ? 'the PRACTICE shop' : 'TikTok (LIVE)';
    if (!confirm(`Restock "${listing.title}" in ${where}?\n\nPut 1 in stock for:\n${open.map((t: any) => t.name).join(', ')}\n\n${taken.length ? `Keep at 0 (taken):\n${taken.map((t: any) => `${t.name} (${t.sale.buyer})`).join(', ')}\n\n` : ''}Buyers on the board are not changed.`)) return;
    setBusy(true);
    try { await act('/api/box/restock', { kind }, (r) => r.message); } catch { /* toast shows it */ } finally { setBusy(false); }
  };
  return (
    <div className="bcard restockbar row wrap">
      <button className="restock" disabled={busy || !open.length || s.tiktok.mode === 'off' || wrongMode} onClick={go}
        title={s.tiktok.mode === 'off' ? 'Turn TikTok on (TikTok tab) to restock from here' : wrongMode ? 'This listing was read in the other TikTok mode' : !open.length ? 'Every division is taken' : 'Put 1 in stock for every open division'}>
        {busy ? 'Restocking…' : `Restock in TikTok (${open.length} open)`}
      </button>
      {s.tiktok.mode === 'off' && <span className="muted">TikTok is OFF: turn it on in the TikTok tab to restock from here.</span>}
      {last && <span className={last.ok ? 'muted' : 'neg'}>{last.ok ? 'Restocked' : 'Restock needs checking'} {new Date(last.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · {last.stocked} division{last.stocked === 1 ? '' : 's'}{last.mode === 'rehearsal' ? ' (practice)' : ''}</span>}
    </div>
  );
}

function ListingCard({ listing, act, target, kind }: { listing: any; act: Act; target: string; kind: Kind }) {
  const [open, setOpen] = useState(!listing);
  const [choices, setChoices] = useState<any[] | null>(null);
  const [pid, setPid] = useState('');
  const [preview, setPreview] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const L = listing;
  const word = kind === 'teams' ? 'team' : 'divisional';
  const find = () => { setBusy(true); api(`/api/box/listings?target=${target}`).then(setChoices).catch((e) => alert(e.message)).finally(() => setBusy(false)); };
  const look = (productId: string) => { setBusy(true); setPid(productId); act('/api/box/listing/preview', { target, productId, kind }).then(setPreview).catch(() => {}).finally(() => setBusy(false)); };
  const use = () => act('/api/box/listing/use', { target, productId: preview.productId, kind }, `${kind === 'teams' ? 'Team' : 'Divisional'} listing saved. Prices are locked in from TikTok.`).then(() => { setOpen(false); setPreview(null); setChoices(null); }).catch(() => {});
  return (
    <div className="bcard listingcard">
      {L ? (
        <div className="row wrap">
          <span><b>Listing:</b> {L.title} <span className="muted">({L.count} {kind === 'teams' ? 'teams' : 'divisions'}, {L.mode === 'live' ? 'real TikTok' : 'practice shop'}, prices read {new Date(L.readAt).toLocaleTimeString()})</span></span>
          {L.mode !== L.activeMode && L.activeMode !== 'off' && <span className="neg">This listing was read in {L.mode} mode; {word} orders are only filled in that mode.</span>}
          <button onClick={() => act('/api/box/listing/use', { target: L.mode, productId: L.productId, kind }, 'Prices re-read from TikTok').catch(() => {})}>Re-read prices</button>
          <button onClick={() => setOpen(!open)}>{open ? 'Close' : 'Change listing'}</button>
        </div>
      ) : <p><b>No {word} listing picked yet.</b> Pick it so TikTok {word} orders fill in by themselves and prices are filled for you. You can still give out {kind === 'teams' ? 'teams' : 'divisions'} by hand without one.</p>}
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
              <p className="hint">Check every {kind === 'teams' ? 'team' : 'division'} and price against Seller Center before you use it. Nothing in TikTok was changed by reading it.</p>
              {preview.problems.length > 0 && <ul className="problems">{preview.problems.map((p: string) => <li key={p}>⚠ {p}</li>)}</ul>}
              <table className="tbl small"><thead><tr><th>{kind === 'teams' ? 'Team' : 'Division'}</th><th>TikTok variant</th><th>Price</th><th>SKU</th></tr></thead><tbody>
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

function OverlayCard({ o, act, kind }: { o: any; act: Act; kind: Kind }) {
  const [edit, setEdit] = useState(false);
  const [url, setUrl] = useState(o.url);
  const status = !o.on ? 'Off: the stream board is not touched.' : o.error ? `Problem: ${o.error} (retrying)` : o.lastOkAt ? `On: synced ${new Date(o.lastOkAt).toLocaleTimeString()}` : 'On: connecting…';
  return (
    <div className="bcard">
      <div className="row wrap">
        <b>{kind === 'teams' ? 'Stream board (32 teams):' : 'Division board:'}</b>
        <span className={o.on ? (o.error ? 'neg' : 'okc') : 'muted'}>{status}</span>
        <button className={o.on ? 'on primary' : 'primary'} onClick={() => act('/api/overlay', { on: !o.on, kind }, o.on ? 'Stream board sync OFF' : `Stream board sync ON: taken ${kind === 'teams' ? 'teams' : 'divisions'} are crossed off`).catch(() => {})}>{o.on ? 'Sync is ON (tap to turn off)' : 'Turn on sync'}</button>
        <button className="link" onClick={() => setEdit(!edit)}>address</button>
      </div>
      {o.on && <p className="hint">While sync is on, this tab decides what is crossed off. Use this tab rather than the old {kind === 'teams' ? 'team' : 'division'} controller page.</p>}
      {edit && (
        <div className="row wrap">
          <input style={{ minWidth: 420 }} value={url} onChange={(e) => setUrl(e.target.value)} />
          <button onClick={() => act('/api/overlay', { on: o.on, url, kind }, 'Address saved').then(() => setEdit(false)).catch(() => {})}>Save</button>
        </div>
      )}
    </div>
  );
}

function TeamRow({ t, s, act, autoPull, kind }: { t: any; s: any; act: Act; autoPull: boolean; kind: Kind }) {
  const [open, setOpen] = useState(false);
  const sale = t.sale;
  if (!sale) return <OpenTeam t={t} s={s} act={act} open={open} setOpen={setOpen} kind={kind} />;
  const tag = sale.kind === 'tiktok' ? 'TikTok' : sale.kind === 'suppy' ? 'Main credit' : sale.payment === 'credit' ? 'Credit' : sale.payment === 'offplatform' ? 'Off-platform' : 'Manual';
  return (
    <div className={`teamrow taken ${sale.kind === 'suppy' ? 'suppy' : ''} ${sale.flag ? 'flagged' : ''}`}>
      <div className="teamline" onClick={() => setOpen(!open)}>
        <span className="tname">{t.name}</span>
        <span className="who">{sale.buyer}</span>
        {kind === 'divisions' && <span className="muted">{t.teams.join(', ')}</span>}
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
          {sale.kind !== 'tiktok' && <TeamPayment sale={sale} s={s} act={act} kind={kind} done={() => setOpen(false)} />}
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

/** Change how a reserved team was paid (e.g. Main credit → off-platform). Credit goes back or is taken as needed. */
function TeamPayment({ sale, s, act, kind, done }: { sale: any; s: any; act: Act; kind: Kind; done: () => void }) {
  const cur = sale.kind === 'suppy' ? 'suppy' : sale.payment;
  const [how, setHow] = useState(cur);
  const [price, setPrice] = useState(sale.price === null ? '' : String(sale.price));
  const key = String(sale.buyer).trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ');
  // balance once this team's own credit is given back
  const bal = Number(s.credits.find((c: any) => c.buyer_key === key)?.balance ?? 0) + Number(sale.creditUsed || 0);
  const p = price === '' ? null : Number(price);
  const usesCredit = how === 'suppy' || how === 'credit';
  const changed = how !== cur || (p !== null && p !== Number(sale.price));
  const save = () => act(`/api/box/teams/${sale.id}/payment`, { how, price: price === '' ? null : price })
    .then((r) => {
      alert(r.leftover === null || r.leftover === undefined ? `${sale.buyer}: payment changed.`
        : r.due > 0 ? `${sale.buyer}: ${money(r.creditUsed)} credit used, OWES ${money(r.due)}.`
        : `${sale.buyer}: ${money(r.creditUsed)} credit used, ${money(r.leftover)} credit left.`);
      done();
    }).catch(() => {});
  return (
    <span className="row wrap teampay">
      Paid with:
      <select value={how} onChange={(e) => setHow(e.target.value)}>
        <option value="suppy">Won on suppy ({kind === 'teams' ? 'Main' : 'suppy'} credit)</option>
        <option value="offplatform">Bought outright: off-platform</option>
        <option value="credit">Bought outright: credit</option>
        <option value="other">Bought outright: other</option>
      </select>
      <input className="small" inputMode="decimal" placeholder="price $" value={price} onChange={(e) => setPrice(e.target.value)} />
      {usesCredit && p !== null && <span className={bal >= p ? 'okc' : 'neg'}>Credit {money(bal)} → {bal >= p ? `${money(bal - p)} left` : `owes ${money(p - Math.max(0, bal))}`}</span>}
      <button className="primary" disabled={!changed} onClick={save}>Save payment</button>
    </span>
  );
}

/**
 * Which case run the break on this tab is from (Bailey runs two at once: Shield Stars 100 box and Splash 50 box).
 * Its hits count in that run's log. New spots, from TikTok or by hand, go to the run picked here.
 */
function BreakRun({ runs, act, kind }: { runs: any; act: Act; kind: Kind }) {
  if (!runs || runs.open.length === 0) return null;
  const cur = kind === 'teams' ? runs.teams : runs.divisions;
  const word = kind === 'teams' ? 'box' : 'divisional';
  const pick = (id: number) => act('/api/box/run', { kind, runId: id }, `This ${word} break now counts in ${runs.open.find((r: any) => r.id === id)?.name}`).catch(() => {});
  if (runs.open.length === 1 && cur) return <p className="breakrun muted">Hits count in the run log for <b>{cur.name}</b>.</p>;
  return (
    <div className={`bcard breakrun ${cur ? "" : "needrun"}`}>
      <div className="row wrap">
        <b>{cur ? `This ${word} break is from:` : `Which run is this ${word} break from?`}</b>
        {runs.open.map((r: any) => (
          <button key={r.id} className={cur?.id === r.id ? 'on primary' : ''} onClick={() => cur?.id !== r.id && pick(r.id)}>{r.name} <span className="muted">({r.opened}/{r.boxes})</span></button>
        ))}
      </div>
      <p className="hint">{cur
        ? `Hits typed here count in the ${cur.name} run log. Switching moves every spot on this board to the other run. New breaks stay on the run picked here until you switch.`
        : `Pick the run so the hits on this board count in the right run log. Until you do, they are not in any run.`}</p>
    </div>
  );
}

/** The break before this one, still being ripped while the next one sells: hits boxes and its own hits card. */
function LastBreak({ prev, act, kind, runs }: { prev: any; act: Act; kind: Kind; runs: any }) {
  const [open, setOpen] = useState(true);
  const n = prev.items.length;
  const lastRun = kind === 'teams' ? runs?.lastTeams : runs?.lastDivisions;
  const choices = [...(runs?.open ?? [])];
  if (lastRun && !choices.some((r: any) => r.id === lastRun.id)) choices.unshift(lastRun);
  return (
    <div className="bcard lastbreak">
      <div className="row wrap">
        <b>Last {kind === 'teams' ? 'box' : 'divisional'} break</b>
        <span className="muted">{n} {kind === 'teams' ? 'team' : 'division'}{n === 1 ? '' : 's'} · moved off the board {new Date(prev.endedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
        {choices.length > 1 ? (
          <label className="muted">Run{' '}
            <select className="breakrun-last" value={lastRun?.id ?? ''} onChange={(e) => e.target.value && act('/api/box/run', { kind, runId: Number(e.target.value), which: 'last' }, 'Last break moved to that run').catch(() => {})}>
              {!lastRun && <option value="">no run</option>}
              {choices.map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
        ) : lastRun && <span className="muted">Run: {lastRun.name}</span>}
        <button className="ghost" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
        <button className="danger" onClick={() => confirm(`Done with the last ${kind === 'teams' ? 'box' : 'divisional'} break? It leaves this tab. Its owners and hits stay in the Run log and history.`) && act('/api/box/last-break/done', { kind }, 'Last break closed').catch(() => {})}>Done with last break</button>
      </div>
      {open && (
        <>
          <p className="hint">Still ripping it? Type its hits here. The board below is the next break. This stays until you tap Done with last break or start another break.</p>
          {prev.items.map((t: any) => (
            <div key={t.sale.id} className="teamline">
              <span className="tname">{t.name}</span>
              <span className="who">{t.sale.buyer}</span>
              <Hits sale={t.sale} act={act} />
            </div>
          ))}
          <HitsCard items={prev.items} act={act} kind={kind} runs={runs} />
        </>
      )}
    </div>
  );
}

function Hits({ sale, act }: { sale: any; act: Act }) {
  const [v, setV] = useState(sale.hits ?? '');
  useEffect(() => setV(sale.hits ?? ''), [sale.hits]);
  const save = () => { if ((sale.hits ?? '') !== v) act(`/api/box/teams/${sale.id}/hits`, { hits: v }, 'Hits saved').catch(() => {}); };
  return <input className="hits" placeholder="Hits, separated by commas (Enter)" value={v} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

function OpenTeam({ t, s, act, open, setOpen, kind }: { t: any; s: any; act: Act; open: boolean; setOpen: (b: boolean) => void; kind: Kind }) {
  const [buyer, setBuyer] = useState('');
  const [how, setHow] = useState(kind === 'teams' ? 'suppy' : 'offplatform');
  const [price, setPrice] = useState('');
  const bal = useMemo(() => Number(s.credits.find((c: any) => c.buyer_key === buyer.trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' '))?.balance ?? 0), [s.credits, buyer]);
  const p = price !== '' ? Number(price) : t.price;
  const usesCredit = how === 'suppy' || how === 'credit';
  const submit = () => {
    if (!buyer.trim()) return;
    act('/api/box/teams', { kind, team: t.abbr, buyer, how: how === 'suppy' ? 'suppy' : 'bought', payment: how === 'suppy' ? 'credit' : how, price: price === '' ? null : price })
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
        <span className="tname">{t.name}</span><span className="muted">open</span>{t.price !== null && <span className="muted">{money(t.price)}</span>}{kind === 'divisions' && <span className="muted">{t.teams.join(', ')}</span>}
      </div>
      {open && (
        <div className="menu">
          <input autoFocus placeholder="Buyer" list="buyers" autoComplete="off" value={buyer} onChange={(e) => setBuyer(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
          <select value={how} onChange={(e) => setHow(e.target.value)}>
            <option value="suppy">Won on suppy (use {kind === 'teams' ? 'Main' : 'suppy'} credit)</option>
            <option value="offplatform">Bought outright: off-platform</option>
            <option value="credit">Bought outright: credit</option>
            <option value="other">Bought outright: other</option>
          </select>
          <input className="small" inputMode="decimal" placeholder={t.price !== null ? String(t.price) : 'price $'} value={price} onChange={(e) => setPrice(e.target.value)} />
          {usesCredit && buyer.trim() && p !== null && (
            <span className={bal >= p ? 'okc' : 'neg'}>Credit {money(bal)} → {bal >= p ? `${money(bal - p)} left` : `owes ${money(p - Math.max(0, bal))}`}</span>
          )}
          {usesCredit && bal <= 0 && <CreditCheck s={s} name={buyer} onPick={setBuyer} />}
          <button className="primary" onClick={submit}>Give {kind === 'teams' ? 'team' : 'division'}</button>
          <button className="ghost" onClick={() => setOpen(false)}>Close</button>
        </div>
      )}
    </div>
  );
}

function PracticeTeamOrder({ items, act, kind }: { items: any[]; act: Act; kind: Kind }) {
  const [team, setTeam] = useState(items[0].abbr);
  const [buyer, setBuyer] = useState('');
  return (
    <div className="rehearsal">
      <h3>Practice shop: buy a {kind === 'teams' ? 'team' : 'division'}</h3>
      <div className="row wrap">
        <select value={team} onChange={(e) => setTeam(e.target.value)}>{items.map((t: any) => <option key={t.abbr} value={t.abbr}>{t.city ? `${t.city} ${t.name}` : t.name}</option>)}</select>
        <input placeholder="Buyer name (random if empty)" value={buyer} onChange={(e) => setBuyer(e.target.value)} />
        <button className="primary" onClick={() => act('/api/rehearsal/team-order', { kind, team, buyer: buyer || `Fan${Math.floor(Math.random() * 900 + 100)}` }, `Practice ${kind === 'teams' ? 'team' : 'division'} order paid: watch it fill in`).then(() => setBuyer('')).catch(() => {})}>Buy {kind === 'teams' ? 'team' : 'division'} (paid)</button>
      </div>
      <p className="hint">Pick "{kind === 'teams' ? 'Practice 10 Box Team Break' : 'Practice Divisional Helmet Break'}" as the listing above first.</p>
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
  const copyShuffled = () => navigator.clipboard.writeText(shuffleEntries(pool).join('\n')).then(() => alert('Copied: every entry on its own line, shuffled.'));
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
        <input placeholder="Name" list="buyers" autoComplete="off" value={buyer} onChange={(ev) => setBuyer(ev.target.value)} />
        <input className="small" placeholder="+5 or -2" value={n} onChange={(ev) => setN(ev.target.value)} />
        <input placeholder="Why (optional)" value={note} onChange={(ev) => setNote(ev.target.value)} />
        <button className="primary" onClick={() => act('/api/giveaway/adjust', { buyer, entries: Number(n), note }, 'Entries updated').then(() => { setN(''); setNote(''); }).catch(() => {})}>Save</button>
      </div>
      <h3>Share and reset</h3>
      <div className="row wrap">
        <a className="btn" href="/api/export/entries.csv">Download entries (spreadsheet)</a>
        <button onClick={copyList}>Copy list</button>
        <button onClick={copyShuffled}>Copy entries shuffled (one per line)</button>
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
  const [slices, setSlices] = useState<string[]>(() => shuffleEntries(pool));
  const [angle, setAngle] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [winner, setWinner] = useState<string | null>(null);
  const angleRef = useRef(0);
  const key = JSON.stringify(pool);
  useEffect(() => { if (!spinning) { setSegs(pool); setSlices(shuffleEntries(pool)); } }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = canvas.current; if (!c) return;
    const ctx = c.getContext('2d')!;
    const size = c.width; const R = size / 2 - 8;
    ctx.clearRect(0, 0, size, size);
    const total = slices.length;
    ctx.save(); ctx.translate(size / 2, size / 2); ctx.rotate(angle);
    if (!total) { ctx.fillStyle = '#222'; ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fill(); }
    const step = (Math.PI * 2) / Math.max(1, total);
    const font = Math.min(22, size / 28, R * step * 0.8);
    slices.forEach((name, i) => {
      const a0 = i * step, a1 = a0 + step;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, a0, a1); ctx.closePath();
      ctx.fillStyle = total > 1 && i === total - 1 && i % COLORS.length === 0 ? COLORS[2] : COLORS[i % COLORS.length];
      ctx.fill(); ctx.strokeStyle = '#000'; ctx.lineWidth = total > 150 ? 0.4 : 1; ctx.stroke();
      if (font >= 6) {
        ctx.save(); ctx.rotate(a0 + step / 2); ctx.textAlign = 'right'; ctx.fillStyle = '#fff';
        ctx.font = `bold ${font}px Arial`;
        ctx.fillText(name.slice(0, 18), R - 12, font / 3); ctx.restore();
      }
    });
    ctx.restore();
    ctx.beginPath(); ctx.arc(size / 2, size / 2, size * 0.07, 0, Math.PI * 2); ctx.fillStyle = '#000'; ctx.fill(); ctx.strokeStyle = '#ff9a1f'; ctx.lineWidth = 4; ctx.stroke();
    // pointer at the top
    ctx.beginPath(); ctx.moveTo(size / 2 - 18, 2); ctx.lineTo(size / 2 + 18, 2); ctx.lineTo(size / 2, 40); ctx.closePath(); ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = '#000'; ctx.stroke();
  }, [slices, angle, big]);

  const spin = async () => {
    if (spinning) return;
    setWinner(null);
    let r: any;
    try { r = await act('/api/giveaway/draw', { excludePrevious: skipPrev }); } catch { return; }
    const p: { name: string; entries: number }[] = r.pool;
    // The server drew the winner (weighted, random). Spin to one of the winner's slices on a freshly shuffled wheel.
    const order = shuffleEntries(p);
    setSegs(p); setSlices(order);
    const total = order.length;
    const mine = order.map((n, i) => (n === r.winner ? i : -1)).filter((i) => i >= 0);
    const k = mine[Math.floor(Math.random() * mine.length)] ?? 0;
    const at = ((k + 0.5) / total) * Math.PI * 2;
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
      {big && <img className="wheellogo" src="/logo.png" alt="" />}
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

// ---------------------------------------------------------------- Hits card (image for Discord #live-hit-results)
// Hits are typed as one line per team, separated by commas. A color can be set by tapping a hit on the card;
// it is saved as a short tag at the end of the hit: #p paint/custom (pink), #m multi (red letters), #c chaser (blue), #n plain.
// Colors combine (#pc, #pm, #pmc): pink + blue splits the cell in half, red letters go on top of any fill.

function HitsCard({ items, act, kind, runs }: { items: any[]; act: Act; kind: Kind; runs?: any }) {
  const [open, setOpen] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const rows = useMemo(() => {
    const taken = items.filter((t) => t.sale).sort((a, b) => a.sale.id - b.sale.id);
    // Group each owner's teams together, owners in the order they first bought.
    const order: string[] = [];
    for (const t of taken) { const k = t.sale.buyer.trim().toLowerCase(); if (!order.includes(k)) order.push(k); }
    return order.flatMap((k) => taken.filter((t) => t.sale.buyer.trim().toLowerCase() === k)).map((t) => ({ t, hits: parseHits(t.sale.hits) }));
  }, [items]);
  const blk = rows.reduce((n, r) => n + r.hits.filter(isBlackBag).length, 0);
  // The image leaves out teams that didn't hit (Bailey, 7 Dec), unless asked to show them.
  const [showEmpty, setShowEmpty] = useState(false);
  const cardRows = useMemo(() => (showEmpty ? rows : rows.filter((r) => r.hits.length > 0)), [rows, showEmpty]);
  const cols = Math.min(5, Math.max(1, ...cardRows.map((r) => r.hits.length)));

  useEffect(() => {
    if (!open) return;
    const c = canvas.current; if (!c) return;
    const W = 1400, rowH = 50, ownerW = 250, teamW = kind === 'teams' ? 210 : 230, hitW = (W - ownerW - teamW) / cols;
    const H = Math.max(1, cardRows.length) * rowH;
    c.width = W; c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    const r = 26;
    ctx.beginPath(); ctx.moveTo(r, 0); ctx.arcTo(W, 0, W, H, r); ctx.arcTo(W, H, 0, H, r); ctx.arcTo(0, H, 0, 0, r); ctx.arcTo(0, 0, W, 0, r); ctx.closePath();
    ctx.fillStyle = '#fff'; ctx.fill(); ctx.clip();
    const fit = (text: string, max: number, size: number) => {
      let sz = size;
      ctx.font = `bold ${sz}px Arial`;
      while (ctx.measureText(text).width > max && sz > 12) { sz -= 1; ctx.font = `bold ${sz}px Arial`; }
    };
    cardRows.forEach((row, i) => {
      const y = i * rowH;
      // team cell
      if (row.t.sale.kind === 'suppy') { ctx.fillStyle = '#ffff00'; ctx.fillRect(ownerW, y, teamW, rowH); }
      ctx.fillStyle = '#111'; fit(row.t.name.toUpperCase(), teamW - 16, 30); ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.fillText(row.t.name.toUpperCase(), ownerW + 8, y + rowH / 2 + 1);
      // hit cells
      for (let j = 0; j < cols; j++) {
        const h = row.hits[j]; const x = ownerW + teamW + j * hitW;
        if (h?.paint && h.chaser) {
          ctx.fillStyle = '#f0d4f5'; ctx.fillRect(x, y, hitW / 2, rowH);
          ctx.fillStyle = '#bfe6f7'; ctx.fillRect(x + hitW / 2, y, hitW / 2, rowH);
        } else if (h?.paint) { ctx.fillStyle = '#f0d4f5'; ctx.fillRect(x, y, hitW, rowH); }
        else if (h?.chaser) { ctx.fillStyle = '#bfe6f7'; ctx.fillRect(x, y, hitW, rowH); }
        if (h) { ctx.fillStyle = h.multi ? '#e53935' : '#111'; fit(h.text.toUpperCase(), hitW - 16, 30); ctx.fillText(h.text.toUpperCase(), x + 8, y + rowH / 2 + 1); }
      }
      // grid lines
      ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(ownerW, y + rowH); ctx.lineTo(W, y + rowH); ctx.stroke();
    });
    // owner cells, merged down
    let i = 0;
    while (i < cardRows.length) {
      let j = i; const k = cardRows[i].t.sale.buyer.trim().toLowerCase();
      while (j + 1 < cardRows.length && cardRows[j + 1].t.sale.buyer.trim().toLowerCase() === k) j++;
      const y0 = i * rowH, y1 = (j + 1) * rowH;
      ctx.fillStyle = '#111'; fit(cardRows[i].t.sale.buyer.toUpperCase(), ownerW - 20, 30); ctx.textAlign = 'center';
      ctx.fillText(cardRows[i].t.sale.buyer.toUpperCase(), ownerW / 2, (y0 + y1) / 2 + 1);
      ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0, y1); ctx.lineTo(ownerW, y1); ctx.stroke();
      i = j + 1;
    }
    ctx.textAlign = 'left';
    ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
    for (const x of [ownerW, ownerW + teamW, ...Array.from({ length: cols - 1 }, (_, j) => ownerW + teamW + (j + 1) * hitW)]) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    ctx.restore();
  }, [open, cardRows, cols, kind]);

  const saveHits = (row: any, hits: Hit[]) => act(`/api/box/teams/${row.t.sale.id}/hits`, { hits: serializeHits(hits) }).catch(() => {});
  const download = () => {
    const a = document.createElement('a');
    a.href = canvas.current!.toDataURL('image/png');
    a.download = `hits-${new Date().toISOString().slice(0, 10)}.png`;
    a.click();
  };
  const copy = () => canvas.current!.toBlob((b) => {
    if (!b) return;
    const CI = (window as any).ClipboardItem;
    if (!CI || !navigator.clipboard?.write) { alert('This browser cannot copy images. Use Download instead.'); return; }
    navigator.clipboard.write([new CI({ 'image/png': b })]).then(() => alert('Hits card copied. Paste it into Discord.')).catch(() => alert('Could not copy. Use Download instead.'));
  });

  return (
    <div className="bcard">
      <div className="row wrap">
        <b>Hits card for Discord</b>
        <span className="muted">{rows.length} {kind === 'teams' ? 'teams' : 'divisions'} · black bags this run: <b>{blk}</b></span>
        <button className={open ? 'on' : ''} onClick={() => setOpen(!open)}>{open ? 'Hide card' : 'Make hits card'}</button>
        {open && <label className="muted"><input type="checkbox" checked={showEmpty} onChange={(e) => setShowEmpty(e.target.checked)} /> include teams with no hits</label>}
      </div>
      {open && (
        <>
          <p className="hint">Tap a hit below to set its colors: Purple (paint/custom, pink on the card), Red (multi) and Blue (chaser). Turn on two if the helmet came with two papers.{runs?.open?.length > 1 ? ' Split break? Tap a hit from the other run\'s box and pick its Run, so it counts in that run log.' : ''} Yellow teams were won on the suppy. Hits with **BLK are counted as black bags.</p>
          <div className="hitchips">
            {rows.map((row) => (
              <div key={row.t.abbr} className="row wrap">
                <span className="tname">{row.t.name}</span>
                {row.hits.length === 0 && <span className="muted">no hits typed</span>}
                <HitChips hits={row.hits} save={(hits) => saveHits(row, hits)} runs={runs?.open?.length ? { open: runs.open, base: row.t.sale.runId ?? null } : undefined} />
              </div>
            ))}
          </div>
          <canvas ref={canvas} className="hitcanvas" />
          <div className="row wrap">
            <button className="primary" onClick={copy}>Copy image</button>
            <button onClick={download}>Download image</button>
          </div>
        </>
      )}
    </div>
  );
}
