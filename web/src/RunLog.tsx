import { Fragment, useEffect, useState } from 'react';
import { api } from './api';
import { Hit, colorClass, parseHits, serializeHits } from '../../src/hits';
import { HitChips, HitTeam } from './HitChip';
import { TEAM_BY_ABBR } from '../../src/teams';

type Act = (path: string, body?: unknown, ok?: string) => Promise<any>;

export function RunLogTab({ runs, act }: { runs: any; act: Act }) {
  // More than one run can be open (e.g. Shield Stars 100 box and Splash 50 box). The one shown is remembered on this device.
  const open: any[] = runs.open ?? (runs.active ? [runs.active] : []);
  const [sel, setSel] = useState<number | null>(() => Number(localStorage.getItem('runlog.runId')) || null);
  const pickRun = (id: number) => { setSel(id); setRenaming(null); setResizing(null); localStorage.setItem('runlog.runId', String(id)); };
  const r = open.find((x) => x.id === sel) ?? open[0] ?? null;
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  // Team each hit counts for, so a chip can move a hit that was logged under the wrong team.
  const teamOf = new Map<string, HitTeam>((r?.hitList ?? []).map((u: any) => [`${u.source}${u.id}-${u.index}`, { current: u.team, suggested: u.options ?? [] }]));
  const teamsFor = (source: string, id: number, n: number) => Array.from({ length: n }, (_, i) => teamOf.get(`${source}${id}-${i}`));
  // Run picker on each hit (split breaks), shown when more than one run is open.
  const openRuns = (runs.open ?? []).map((x: any) => ({ id: x.id, name: x.name }));
  const runsFor = (base: number | null) => ({ open: openRuns, base });
  const [name, setName] = useState('');
  const [size, setSize] = useState('');
  const [resizing, setResizing] = useState<string | null>(null);
  const [hit, setHit] = useState('');
  const [buyer, setBuyer] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [paste, setPaste] = useState('');
  const [lastImport, setLastImport] = useState<any | null>(null);
  // How "Hits this run" is listed; remembered on this device so it stays put between breaks.
  const [hitView, setHitView] = useState<'order' | 'team'>(() => (localStorage.getItem('runlog.hitView') === 'team' ? 'team' : 'order'));
  const pickView = (v: 'order' | 'team') => { setHitView(v); localStorage.setItem('runlog.hitView', v); };
  const doImport = () => act('/api/runs/import', { text: paste, runId: r?.id }).then((x) => { setLastImport(x); setPaste(''); }).catch(() => {});
  const start = (boxes: number) => act('/api/runs/start', { name, boxes }, `${name.trim() || `${boxes} box`} run started`).then((x) => { setName(''); setSize(''); setAdding(false); if (x?.id) pickRun(x.id); }).catch(() => {});
  // Clear the boxes only if nothing new was typed while the hit was saving.
  const add = () => { if (hit.trim()) { const sent = hit, sentBuyer = buyer; act('/api/runs/singles', { hit, buyer, runId: r?.id }, `Hit logged in ${r?.name}`).then(() => { setHit((v) => (v === sent ? '' : v)); setBuyer((v) => (v === sentBuyer ? '' : v)); }).catch(() => {}); } };
  return (
    <div className="panel">
      <h2>Run log</h2>
      <DiscordPanel d={runs.discord} act={act} />
      {open.length > 0 && (
        <div className="runpicker">
          {open.length > 1 && <b>Runs open:</b>}
          {open.length > 1 && open.map((x) => (
            <button key={x.id} className={x.id === r?.id ? 'on primary' : ''} onClick={() => pickRun(x.id)}>{x.name} <span className="muted">({x.opened}/{x.boxes})</span></button>
          ))}
          {!adding && <button className="ghost" onClick={() => setAdding(true)}>+ Start another run</button>}
        </div>
      )}
      {(!r || adding) && (
        <div className="bcard">
          {!r
            ? <p><b>No run open.</b> Start one when you open the first box of a new case run. It stays open across breaks and nights until you end it.</p>
            : <p><b>Start another run</b> alongside {open.map((x) => x.name).join(' and ')}. Give it a name so you can tell them apart. Each box break and divisional break is then marked with the run it is from on its tab.</p>}
          <div className="row wrap">
            <input placeholder={r ? 'Name, e.g. Splash' : 'Name (optional), e.g. Shield Stars'} value={name} onChange={(e) => setName(e.target.value)} />
            <button className="primary" onClick={() => start(50)}>Start 50 box run</button>
            <button className="primary" onClick={() => start(100)}>Start 100 box run</button>
            <span className="muted">or</span>
            <input className="small" inputMode="numeric" aria-label="Number of boxes" placeholder="e.g. 12" value={size} onChange={(e) => setSize(e.target.value.replace(/\D/g, ''))} />
            <button className="primary" disabled={!Number(size)} onClick={() => start(Number(size))}>Start {Number(size) ? `${Number(size)} box` : 'this size'} run</button>
            {r && <button className="link" onClick={() => { setAdding(false); setName(''); setSize(''); }}>cancel</button>}
          </div>
        </div>
      )}
      {r && (
        <>
          <div className="bcard">
            <div className="row wrap">
              {renaming === null
                ? <><b>{r.name}</b><button className="link" onClick={() => setRenaming(r.name)}>rename</button></>
                : <><input value={renaming} onChange={(e) => setRenaming(e.target.value)} style={{ width: 160 }} /><button onClick={() => act('/api/runs/rename', { runId: r.id, name: renaming }, 'Run renamed').then(() => setRenaming(null)).catch(() => {})}>Save</button><button className="link" onClick={() => setRenaming(null)}>cancel</button></>}
              <span className="muted">started {new Date(r.startedAt).toLocaleDateString()}</span>
              <span>Boxes opened: <b>{r.opened}</b> of {r.boxes}</span>
              {resizing === null
                ? <button className="link" onClick={() => setResizing(String(r.boxes))}>change size</button>
                : <><input className="small" inputMode="numeric" aria-label="Boxes in this run" value={resizing} onChange={(e) => setResizing(e.target.value.replace(/\D/g, ''))} /><button disabled={!Number(resizing)} onClick={() => act('/api/runs/size', { runId: r.id, boxes: Number(resizing) }, `${r.name} is now a ${Number(resizing)} box run`).then(() => setResizing(null)).catch(() => {})}>Save size</button><button className="link" onClick={() => setResizing(null)}>cancel</button></>}
              <button onClick={() => act('/api/runs/boxes', { delta: -1, runId: r.id }).catch(() => {})}>−1</button>
              <button onClick={() => act('/api/runs/boxes', { delta: 1, runId: r.id }).catch(() => {})}>+1 box</button>
            </div>
            <div className="runbar"><div style={{ width: `${Math.round((r.opened / r.boxes) * 100)}%` }} /></div>
            <p className="hint">Counts by itself: each hit logged (typed or pasted) adds 1 box, and removing a hit takes it back off. Use +1 or −1 only for a box that had no hit or more than one.{r.opened !== r.counts.hits && <> {r.counts.hits} {r.counts.hits === 1 ? 'hit' : 'hits'} logged, {r.opened} {r.opened === 1 ? 'box' : 'boxes'} counted.{r.counts.hits <= r.boxes && <> <button className="link" onClick={() => act('/api/runs/boxes', { value: r.counts.hits, runId: r.id }, 'Box count matches the hits').catch(() => {})}>Match the hits</button></>}</>}</p>
            <div className="row wrap discordstyle">
              <span className="muted">Discord counts:</span>
              <button className={r.discordStyle !== 'purple_sf' ? 'on' : ''} onClick={() => r.discordStyle === 'purple_sf' && act('/api/runs/discord-style', { runId: r.id, style: 'full' }, `${r.name}: Discord shows every color`).catch(() => {})}>All colors</button>
              <button className={r.discordStyle === 'purple_sf' ? 'on' : ''} onClick={() => r.discordStyle !== 'purple_sf' && act('/api/runs/discord-style', { runId: r.id, style: 'purple_sf' }, `${r.name}: Discord shows Purple and SF only`).catch(() => {})}>Purple and SF only</button>
            </div>
          </div>
          <Tiles c={r.counts} />
          <TeamCounts r={r} act={act} />
          <h3>Log a single hit (domes and other singles)</h3>
          <div className="row wrap">
            <input style={{ minWidth: 320 }} placeholder="e.g. Emmitt Smith Dome **BLK" value={hit} onChange={(e) => setHit(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
            <input placeholder="Who got it (optional)" list="buyers" autoComplete="off" value={buyer} onChange={(e) => setBuyer(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
            <button className="primary" onClick={add}>Log hit</button>
          </div>
          <p className="hint">Counted automatically: **BLK = black, SF = speedflex, paint/custom/1/1 = purple, duals and A/B names = multi (red). Tap a hit to set its colors, fix its team (if it was logged under the wrong one) or fix a typo in the name: Purple, Red and Blue can each be on, so a helmet with two papers counts in both. One hit can count more than once, e.g. a custom SF on purple and blue paper is purple, blue and SF. Hits typed on the Teams and Divisionals tabs come in by themselves{open.length > 1 ? `, for the breaks marked ${r.name} on those tabs` : ' while the run is open'}.</p>
          <details className="bcard">
            <summary><b>Paste hits from your spreadsheet</b> (for hits from before this run was started in the app)</summary>
            <p className="hint">Copy the rows from your sheet (owner, team, hits, and DIVISIONAL + division if it was a divisional) and paste them here. A blank owner means the owner from the row above.</p>
            <textarea className="paste" rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'OROD\tCOWBOYS\tCEEDEE LAMB FANATICS 1/1\n\t49ERS\tCMC'} />
            <div className="row wrap">
              <button className="primary" disabled={!paste.trim()} onClick={doImport}>Add to {open.length > 1 ? r.name : 'this run'}</button>
              {lastImport && <span className="okc">Added {lastImport.imported} hits. <button className="link" onClick={() => act('/api/runs/import/undo', { batch: lastImport.batch }, 'Import undone').then(() => setLastImport(null)).catch(() => {})}>Undo that import</button></span>}
            </div>
          </details>
          <div className="row wrap">
            <h3>Hits this run</h3>
            <button className={hitView === 'order' ? 'on' : ''} onClick={() => pickView('order')}>In order logged</button>
            <button className={hitView === 'team' ? 'on' : ''} onClick={() => pickView('team')}>By team</button>
          </div>
          {hitView === 'team' ? <HitsByTeam r={r} act={act} runsFor={runsFor} /> : <table className="tbl small"><tbody>
            {r.divs.map((d: any) => {
              const hits = parseHits(d.hits);
              return (
                <tr key={'d' + d.id}><td>{d.team}</td><td>{d.buyer}</td><td>
                  <HitChips hits={hits} teams={teamsFor('sale', d.id, hits.length)} runs={runsFor(d.run_id ?? null)} save={(hs) => act(`/api/box/teams/${d.id}/hits`, { hits: serializeHits(hs) }).catch(() => {})} />
                </td><td className="muted">{d.board === 'divisions' ? 'divisional' : 'team break'}</td></tr>
              );
            })}
            {r.singles.map((s: any) => {
              const hits = parseHits(s.hit);
              return (
                <tr key={'s' + s.id}><td>{s.team ?? 'Single'}</td><td><OwnerCell s={s} act={act} /></td><td>
                  <HitChips hits={hits} teams={teamsFor('single', s.id, hits.length)} runs={runsFor(s.run_id ?? null)} save={(hs) => act(`/api/runs/singles/${s.id}`, { hit: serializeHits(hs) }).catch(() => {})} />
                </td><td>{s.source !== 'single' && <span className="muted">{s.source === 'divisional' ? 'divisional' : 'team break'} · pasted </span>}<button className="link" onClick={() => confirm(`Remove "${s.hit}" from the run log?`) && act(`/api/runs/singles/${s.id}`, { remove: true }, 'Removed').catch(() => {})}>remove</button></td></tr>
              );
            })}
            {r.divs.length + r.singles.length === 0 && <tr><td className="muted">No hits yet this run.</td></tr>}
          </tbody></table>}
          <h3>End of the run{open.length > 1 ? `: ${r.name}` : ''}</h3>
          <div className="row wrap">
            <input placeholder="Type END" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} style={{ width: 110 }} />
            <button className="danger endrun" disabled={confirmText !== 'END'} onClick={() => act('/api/runs/end', { runId: r.id }, `${r.name} ended and saved`).then(() => setConfirmText('')).catch(() => {})}>End this run</button>
          </div>
        </>
      )}
      {runs.past.length > 0 && (
        <>
          <PastRuns runs={runs} act={act} />
        </>
      )}
    </div>
  );
}

/** Ended runs. Click one to see how many helmets came out of each team and which hits they were. */
function PastRuns({ runs, act }: { runs: any; act: Act }) {
  const [openId, setOpenId] = useState<number | null>(null);
  return (
    <>
      <h3>Past runs</h3>
      <p className="hint">Click a run to see how many helmets it hit for each team.</p>
      <table className="tbl small pastruns">
        <thead><tr><th>Run</th><th>Boxes</th><th>Hits</th><th>Black</th><th>Purple</th><th>Multi</th><th>SF</th><th>Blue</th></tr></thead>
        <tbody>{runs.past.map((p: any) => (
          <Fragment key={p.id}>
            <tr className={`pastrun ${p.id === openId ? 'on' : ''}`} onClick={() => setOpenId(p.id === openId ? null : p.id)}>
              <td><button className="link" aria-expanded={p.id === openId}>{p.id === openId ? '▾' : '▸'} {p.name}</button></td>
              <td>{p.opened}/{p.boxes}</td><td>{p.counts.hits}</td><td>{p.counts.black}</td><td>{p.counts.purple}</td><td>{p.counts.multi}</td><td>{p.counts.sf}</td><td>{p.counts.blue}</td>
            </tr>
            {p.id === openId && <tr className="pastdetail"><td colSpan={8}><PastRun id={p.id} runs={runs} act={act} /></td></tr>}
          </Fragment>
        ))}</tbody>
      </table>
    </>
  );
}

function PastRun({ id, runs, act }: { id: number; runs: any; act: Act }) {
  const [r, setR] = useState<any | null>(null);
  const [failed, setFailed] = useState(false);
  // Loads again when the run log refreshes, so a hit fixed in this run shows right away.
  useEffect(() => {
    let live = true;
    api(`/api/runs/${id}`).then((x) => { if (live) { setR(x); setFailed(false); } }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [id, runs]);
  if (!r) return <p className="muted">{failed ? 'Could not load this run. Click it again to retry.' : 'Loading…'}</p>;
  const teams = r.teamCounts.filter((t: any) => t.count > 0).sort((a: any, b: any) => b.count - a.count || a.name.localeCompare(b.name));
  const day = (d: string) => new Date(d).toLocaleDateString();
  return (
    <>
      <p className="muted">{day(r.startedAt)} to {day(r.endedAt)}</p>
      <TeamCounts r={r} act={act} past />
      {teams.length > 0 && (
        <table className="tbl small pasthits"><tbody>
          {teams.map((t: any) => (
            <tr key={t.abbr}>
              <td><b>{t.name}</b></td><td>{t.count}</td>
              <td>{r.hitList.filter((h: any) => h.team === t.abbr).map((h: any) => <span key={`${h.source}${h.id}-${h.index}`} className={`hitchip ro ${colorClass(parseHits(h.raw)[h.index])}`} title={h.buyer ?? undefined}>{h.text}</span>)}</td>
            </tr>
          ))}
        </tbody></table>
      )}
    </>
  );
}

/** Run log in Discord: one message per night, edited as boxes are opened and hits typed. */
function DiscordPanel({ d, act }: { d: any; act: Act }) {
  const [url, setUrl] = useState('');
  if (!d) return null;
  const save = (on: boolean) => act('/api/runs/discord', { on, url }, on ? 'Run log will post to Discord' : 'Discord posting off').then(() => setUrl('')).catch(() => {});
  return (
    <details className="bcard discord" open={!d.hasUrl || !!d.error}>
      <summary><b>Discord</b>{' '}
        {d.on ? (d.error ? <span className="neg">posting is on, but the last try failed</span> : <span className="okc">posting the run log{d.lastOkAt ? `, last update ${new Date(d.lastOkAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}</span>) : <span className="muted">off</span>}
      </summary>
      <p className="hint">Posts the run log (boxes opened, color counts, helmets by team and every hit) to a Discord channel and keeps that message updated during the stream, about every 15 seconds. Each night gets its own message on the first box or hit of the night; last night's stays as it ended. When a run ends, its messages are cleared from Discord (the run stays here in Past runs). Buyer names are not posted. Nobody is pinged.</p>
      {d.error && <p className="neg">{d.error}</p>}
      <div className="row wrap">
        <input style={{ minWidth: 360 }} placeholder={d.url ? `Saved: ${d.url}` : 'Paste the Discord webhook link'} value={url} onChange={(e) => setUrl(e.target.value)} />
        {d.on
          ? <>{url.trim() && <button onClick={() => save(true)}>Save link</button>}<button onClick={() => save(false)}>Turn off</button></>
          : <button className="primary" disabled={!url.trim() && !d.hasUrl} onClick={() => save(true)}>Turn on</button>}
        {d.on && <button onClick={() => act('/api/runs/discord/post-now', {}, 'A fresh message will post in a few seconds').catch(() => {})}>Post a fresh message now</button>}
        {d.hasUrl && d.endedPosts > 0 && <button onClick={() => confirm(`Delete the ${d.endedPosts} Discord message${d.endedPosts === 1 ? '' : 's'} for ended runs? The runs and their hits stay in the app.`) && act('/api/runs/discord/clear-ended', {}).then((r: any) => alert(r.failed ? `Cleared ${r.cleared}. ${r.failed} couldn't be deleted yet: tap Clear ended runs again in a minute.` : `Cleared ${r.cleared} message${r.cleared === 1 ? '' : 's'} from Discord.`)).catch(() => {})}>Clear ended runs from Discord ({d.endedPosts})</button>}
      </div>
      {!d.hasUrl && <p className="hint">In Discord: open the channel's settings → Integrations → Webhooks → New Webhook, name it (e.g. Run log), then Copy Webhook URL and paste it here.</p>}
    </details>
  );
}

function Tiles({ c }: { c: any }) {
  const t = [['Black', c.black, 'black'], ['Purple', c.purple, 'purple'], ['Multi (red)', c.multi, 'multi'], ['SF', c.sf, 'sf'], ['Blue', c.blue, 'blue'], ['All hits', c.hits, 'all']] as const;
  return <div className="tiles">{t.map(([l, v, k]) => <div key={l} className={`tile t-${k}`}><div className="v">{v}</div><div className="l">{l}</div></div>)}</div>;
}

function TeamCounts({ r, act, past = false }: { r: any; act: Act; past?: boolean }) {
  // A past run is looked back on (most hit first, nothing is "due" anymore).
  const [sort, setSort] = useState<'due' | 'most'>(past ? 'most' : 'due');
  const list = [...r.teamCounts].sort((a: any, b: any) => (sort === 'due' ? a.count - b.count : b.count - a.count) || a.name.localeCompare(b.name));
  const min = Math.min(...r.teamCounts.map((t: any) => t.count));
  const setTeam = (u: any, abbr: string) => {
    const hits = parseHits(u.raw).map((h, i) => (i === u.index ? { ...h, team: abbr } : h));
    const path = u.source === 'sale' ? `/api/box/teams/${u.id}/hits` : `/api/runs/singles/${u.id}`;
    act(path, u.source === 'sale' ? { hits: serializeHits(hits) } : { hit: serializeHits(hits) }).catch(() => {});
  };
  return (
    <div className="bcard">
      <div className="row wrap">
        <b>Helmets hit per team{past ? `: ${r.name}` : ' this run'}</b>
        <button className={sort === 'due' ? 'on' : ''} onClick={() => setSort('due')}>{past ? 'Least hit first' : 'Most due first'}</button>
        <button className={sort === 'most' ? 'on' : ''} onClick={() => setSort('most')}>Most hit first</button>
        <button onClick={() => navigator.clipboard.writeText(list.map((t: any) => `${t.name.toUpperCase()} ${t.count}`).join('\n')).then(() => alert('Copied'))}>Copy list</button>
      </div>
      <div className="teamcounts">
        {list.map((t: any) => <div key={t.abbr} className={`tc ${!past && t.count === min ? 'due' : ''}`}><span>{t.name}</span><b>{t.count}</b></div>)}
      </div>
      {r.unassigned.length > 0 && (
        <>
          <p className="hint">{r.unassigned.length} hit{r.unassigned.length > 1 ? 's' : ''} without a team yet (divisional hits and singles). Pick the team so it counts. Starting a divisional hit with the team name, like "Broncos John Elway", fills it in by itself.</p>
          <table className="tbl small"><tbody>
            {r.unassigned.map((u: any) => (
              <tr key={`${u.source}${u.id}-${u.index}`}><td>{u.where}</td><td>{u.text}</td><td>
                <select defaultValue="" onChange={(e) => e.target.value && setTeam(u, e.target.value)}>
                  <option value="">which team?</option>
                  {u.options.map((a: string) => <option key={a} value={a}>{TEAM_BY_ABBR.get(a)?.name ?? a}</option>)}
                </select>
              </td></tr>
            ))}
          </tbody></table>
        </>
      )}
    </div>
  );
}

/** Hits this run grouped under the team whose helmet they came out of (A to Z), with hits that have no team yet last. */
function HitsByTeam({ r, act, runsFor }: { r: any; act: Act; runsFor: (base: number | null) => { open: { id: number; name: string }[]; base: number | null } }) {
  const groups = new Map<string, any[]>();
  for (const h of r.hitList ?? []) {
    const k = h.team ?? '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(h);
  }
  const name = (abbr: string) => (abbr ? TEAM_BY_ABBR.get(abbr)?.name ?? abbr : 'No team yet');
  const keys = [...groups.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : name(a).localeCompare(name(b))));
  // Saving one chip rewrites that row's whole hit list with just this hit changed.
  const save = (u: any, h: Hit) => {
    const hits = parseHits(u.raw).map((x, i) => (i === u.index ? h : x));
    const path = u.source === 'sale' ? `/api/box/teams/${u.id}/hits` : `/api/runs/singles/${u.id}`;
    act(path, u.source === 'sale' ? { hits: serializeHits(hits) } : { hit: serializeHits(hits) }).catch(() => {});
  };
  if (keys.length === 0) return <table className="tbl small"><tbody><tr><td className="muted">No hits yet this run.</td></tr></tbody></table>;
  return (
    <table className="tbl small hitsbyteam"><tbody>
      {keys.map((k) => (
        <Fragment key={k || 'none'}>
          <tr className="teamhead"><td colSpan={3}><b>{name(k)}</b> <span className="muted">{groups.get(k)!.length} hit{groups.get(k)!.length > 1 ? 's' : ''}</span></td></tr>
          {groups.get(k)!.map((u) => (
            <tr key={`${u.source}${u.id}-${u.index}`}>
              <td>{u.buyer ?? <span className="muted">no owner</span>}</td>
              <td><HitChips hits={[parseHits(u.raw)[u.index]]} teams={[{ current: u.team, suggested: u.options ?? [] }]} runs={runsFor(u.baseRun ?? null)} save={(hs) => save(u, hs[0])} /></td>
              <td className="muted">{u.kind}</td>
            </tr>
          ))}
        </Fragment>
      ))}
    </tbody></table>
  );
}

/** Who got a single or pasted hit. Blank owners (e.g. pasted rows after an empty line) show a box to type the name. */
function OwnerCell({ s, act }: { s: any; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(s.buyer ?? '');
  const save = () => act(`/api/runs/singles/${s.id}`, { buyer: v }, 'Owner saved').then(() => setEditing(false)).catch(() => {});
  if (!editing && s.buyer) return <button className="link owner" title="Change who got it" onClick={() => { setV(s.buyer); setEditing(true); }}>{s.buyer}</button>;
  return (
    <span className="row">
      <input className="ownerin" list="buyers" autoComplete="off" placeholder="Owner" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} style={{ width: 110 }} />
      <button onClick={save} disabled={!v.trim() && !s.buyer}>Save</button>
      {s.buyer && <button className="link" onClick={() => setEditing(false)}>cancel</button>}
    </span>
  );
}
