import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import '@fontsource/oswald/latin-500.css';
import '@fontsource/oswald/latin-700.css';
import { api, subscribe } from './api';

// "Who has what" for the stream (Bailey, 7 Dec): every team (or division) and its owner, on one screen,
// shown right before ripping so viewers can screenshot it. The page stays in LIVE Studio as a Link source and
// is see-through until "Show on stream" is pressed on the Teams or Divisionals tab.
//   ?show=teams | ?show=divisions  always show (for a test or a scene of its own)
//
// Fit (Bailey, 9 Dec): on a phone TikTok crops the sides of the 9:16 picture and covers the top (shop name,
// Join, viewers) and the bottom (chat, product card). The board sits inside the part every viewer can see:
// 11% in from each side, from 15% down to 63% down, and shrinks itself to fit there. The Link source should
// fill the whole 9:16 canvas. To move the box:  ?top=15&bottom=63&side=11  (percent of the canvas).
// Teams won in a Suppy are not marked here: that is for the console only.

const SIDES = ['AFC', 'NFC'];
const DIVS = ['East', 'North', 'South', 'West'];

function pct(q: URLSearchParams, key: string, def: number, lo: number, hi: number) {
  const n = Number(q.get(key));
  return q.has(key) && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
}

export function RosterOverlay({ token }: { token: string }) {
  const q = new URLSearchParams(location.search);
  const force = q.get('show');
  const top = pct(q, 'top', 15, 0, 60);
  const bottom = pct(q, 'bottom', 63, top + 20, 100);
  const side = pct(q, 'side', 11, 0, 30);
  const [s, setS] = useState<any>(null);
  const load = useCallback(() => { api(`/api/display/${token}/state`).then(setS).catch(() => {}); }, [token]);
  useEffect(() => { load(); return subscribe(`/api/display/${token}/events`, load); }, [load, token]);
  useEffect(() => {
    document.documentElement.classList.add('overlay-page');
    return () => document.documentElement.classList.remove('overlay-page');
  }, []);

  const safe = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  let roster = s?.roster ?? null;
  if (!roster && s && (force === 'teams' || force === 'divisions')) roster = s.rosterPreview?.[force] ?? null;

  // Shrink a long buyer name until it fits its row, then shrink the whole board until it fits the safe box.
  const fit = useCallback(() => {
    const box = safe.current, p = panel.current;
    if (!box || !p) return;
    p.querySelectorAll<HTMLElement>('.ro-who').forEach((el) => {
      el.style.fontSize = '';
      const base = parseFloat(getComputedStyle(el).fontSize);
      for (let k = 1; k > .6 && el.scrollWidth > el.clientWidth + 1; k -= .05) el.style.fontSize = `${base * k}px`;
    });
    const h = p.offsetHeight, w = p.offsetWidth;
    setScale(Math.min(1, box.clientHeight / h, box.clientWidth / w));
  }, []);
  useLayoutEffect(() => { fit(); }, [fit, roster]);
  useEffect(() => {
    addEventListener('resize', fit);
    document.fonts?.ready.then(fit);
    return () => removeEventListener('resize', fit);
  }, [fit]);

  if (!roster) return null;
  const teams = roster.board === 'teams';
  const taken = roster.items.filter((i: any) => i.buyer).length;
  const row = (i: any, big = false) => (
    <div key={i.name} className={`ro-row ${big ? 'big' : ''} ${i.buyer ? '' : 'open'}`}>
      <span className="ro-team">{i.name.toUpperCase()}{big && <small>{i.teams.join(' · ')}</small>}</span>
      <span className="ro-who">{i.buyer ?? 'OPEN'}</span>
    </div>
  );
  return (
    <div className="ro-stage">
      <div className="ro-safe" ref={safe} style={{ top: `${top}%`, bottom: `${100 - bottom}%`, left: `${side}%`, right: `${side}%` }}>
        <div className="ro-panel" ref={panel} style={{ transform: `scale(${scale})` }}>
          <div className="ro-head">
            <img src="/logo.jpg" alt="" />
            <div className="ro-headtext">
              <div className="ro-brand">BUCKS BREAKS RIPS</div>
              <div className="ro-title">WHO HAS <b>WHAT</b></div>
              <div className="ro-sub">{roster.title ?? (teams ? 'Pick your team break' : 'Divisional break')}</div>
            </div>
            <div className={`ro-count ${taken === roster.items.length ? 'full' : ''}`}><b>{taken}/{roster.items.length}</b>TAKEN</div>
          </div>
          <div className={`ro-cols ${teams ? 'teams' : 'divs'}`}>
            {SIDES.map((sd) => (
              <div key={sd} className="ro-col">
                {teams
                  ? DIVS.map((d) => `${sd} ${d}`).map((div) => (
                    <div key={div} className="ro-div">
                      <div className="ro-divh">{div.toUpperCase()}</div>
                      {roster.items.filter((i: any) => i.group === div).map((i: any) => row(i))}
                    </div>
                  ))
                  : (
                    <div className="ro-div">
                      <div className="ro-divh">{sd}</div>
                      {roster.items.filter((i: any) => i.group === sd).map((i: any) => row(i, true))}
                    </div>
                  )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
