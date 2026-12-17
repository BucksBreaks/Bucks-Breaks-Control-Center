import { useCallback, useEffect, useState } from 'react';
import { api, subscribe } from './api';
import { MoveUpFlash } from './MoveUpFlash';

// Viewer-facing level strip for the stream (option A, Bailey 7 Dec). Never show the word "Suppy" on screen:
// TikTok flags it (Bailey 13 Dec), so the overlay says BREAK instead. Transparent background, for an
// OBS / TikTok LIVE Studio browser source. It follows the level being sold (newest buyer, winner or flip),
// unless a level is pinned from the console (Settings → Display screens).
//   ?style=slim  smaller strip: level badge on the left, no header row
//   ?flash=0     no name flash when winners move up a level

const SHORT = (name: string) => name.replace(/^(AFC|NFC) (East|North|South|West)$/, (_, c, d) => `${c} ${d[0]}`);
const NEW_SEC = 90; // winners moved up glow purple this long

export function pickLevel(s: any): any | null {
  const withRound = s.levels.filter((l: any) => l.rounds.some((r: any) => r.status === 'current'));
  if (!withRound.length) return null;
  if (s.suppyPin) { const p = withRound.find((l: any) => l.level === s.suppyPin); if (p) return p; }
  const cur = (l: any) => l.rounds.find((r: any) => r.status === 'current');
  let best = withRound[0];
  for (const l of withRound) if (cur(l).lastActivity > cur(best).lastActivity) best = l;
  return best;
}

export function SuppyOverlay({ token }: { token: string }) {
  const qs = new URLSearchParams(location.search);
  const slim = qs.get('style') === 'slim';
  const [s, setS] = useState<any>(null);
  const [loadedAt, setLoadedAt] = useState(Date.now());
  const [, tick] = useState(0);
  const load = useCallback(() => {
    api(`/api/display/${token}/state`).then((x) => { setS(x); setLoadedAt(Date.now()); }).catch(() => {});
  }, [token]);
  useEffect(() => { load(); return subscribe(`/api/display/${token}/events`, load); }, [load, token]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 5000); return () => clearInterval(t); }, []);
  useEffect(() => {
    document.documentElement.classList.add('overlay-page');
    return () => document.documentElement.classList.remove('overlay-page');
  }, []);
  if (!s) return null;
  // The flash sits beside the strip, always in the same place, so it keeps track of who it has already shown.
  return <>{qs.get('flash') !== '0' && <MoveUpFlash moves={s.moveUps} />}{strip(s, slim, loadedAt)}</>;
}

function strip(s: any, slim: boolean, loadedAt: number) {
  const lv = pickLevel(s);
  if (!lv) return null;
  const r = lv.rounds.find((x: any) => x.status === 'current');
  const label = lv.main ? 'MAIN' : lv.level;
  const sold = r.spots.filter((sp: any) => sp.buyer).length;
  const open = r.spots.filter((sp: any) => !sp.buyer && !sp.reserved).length;
  const full = sold === 8;
  const winDivs = new Map<string, any>((r.cards ?? []).filter((c: any) => c.division).map((c: any) => [c.division, c]));
  const flipped = winDivs.size;
  const since = (Date.now() - loadedAt) / 1000;
  const status = full ? <span className="so-flip">FULL · FLIP {flipped}/{r.flipsTotal || '?'}</span> : <span className="so-open">{open} OPEN</span>;

  const tiles = r.spots.map((sp: any) => {
    const win = winDivs.has(sp.name);
    const fresh = sp.winner && sp.ageSec !== null && sp.ageSec + since < NEW_SEC;
    const cls = win ? 'win' : sp.buyer ? (fresh ? 'taken new' : 'taken') : sp.reserved ? 'held' : 'open';
    const text = sp.buyer ?? (sp.reserved ? (sp.reservedNext ? 'NEXT' : 'HELD') : 'OPEN');
    return (
      <div key={sp.name} className={`so-t ${cls}`}>
        <div className="so-d">{SHORT(sp.name)}{win ? ' · WINS' : ''}</div>
        <div className="so-n">{text}</div>
      </div>
    );
  });

  if (slim) {
    return (
      <div className="so-panel slim">
        <div className="so-badge"><span>BREAK</span><b>{label}</b><small>{full ? `FLIP ${flipped}/${r.flipsTotal || '?'}` : `${open} OPEN`}</small></div>
        <div className="so-grid">{tiles}</div>
      </div>
    );
  }
  return (
    <div className="so-panel">
      <div className="so-hdr">
        <div className="so-title">BREAK <b>{label}</b> · DIVISIONS <span className="so-status">{status}</span></div>
        <div className="so-tabs">
          {s.levels.map((l: any) => {
            const c = l.rounds.find((x: any) => x.status === 'current');
            if (!c) return null;
            const n = c.spots.filter((sp: any) => sp.buyer).length;
            return <span key={l.level} className={`so-tab ${l.level === lv.level ? 'on' : ''}`}>{l.main ? 'MAIN' : l.level} {n}/8</span>;
          })}
        </div>
      </div>
      <div className="so-grid">{tiles}</div>
    </div>
  );
}
