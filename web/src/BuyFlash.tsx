import { useEffect, useLayoutEffect, useRef, useState } from 'react';

// When someone buys a spot, flash their name across the stream overlay, then shrink it into the spot they bought
// (Bailey, 29 Dec). One buyer at a time. Never says "Suppy" (TikTok flags it).

const FRESH_SEC = 30;   // a purchase older than this when first seen (connection was down) is not flashed
const NORMAL = { show: 1700, fly: 600, land: 900 };
const QUICK = { show: 900, fly: 450, land: 550 };   // used while several buyers are waiting
const QUICK_FROM = 3;

/** Lets the purchase flash and the move-up flash take turns instead of covering each other. */
export type Stage = { turn: number; take: (who: string) => boolean; release: (who: string) => void };
export function useStage(): Stage {
  const owner = useRef<string | null>(null);
  const [turn, setTurn] = useState(0);
  return {
    turn,
    take: (who) => { if (owner.current && owner.current !== who) return false; owner.current = who; return true; },
    release: (who) => { if (owner.current === who) { owner.current = null; setTurn((n) => n + 1); } },
  };
}

type Shown = { ids: number[]; buyer: string; level: string; seq: number; label: string; speed: typeof NORMAL };
export type BuyFlashState = { shown: Shown | null; phase: 'show' | 'fly' | 'land'; waiting: Set<number> };

type Bought = { id: number; buyer: string; name: string; level: string; seq: number; main: boolean; next: boolean; ageSec: number };
function boughtSpots(s: any): Bought[] {
  return s.levels.flatMap((l: any) => l.rounds.flatMap((r: any) => r.spots.filter((sp: any) => sp.buy && sp.buyer).map((sp: any) => (
    { id: sp.buy, buyer: sp.buyer, name: sp.name, level: l.level, seq: r.seq, main: l.main, next: r.status === 'next', ageSec: sp.ageSec ?? Infinity }))));
}

export function useBuyFlash(s: any, enabled: boolean, stage: Stage): BuyFlashState {
  const seen = useRef<Set<number> | null>(null);
  const [queue, setQueue] = useState<number[]>([]);
  const [shown, setShown] = useState<Shown | null>(null);
  const [phase, setPhase] = useState<BuyFlashState['phase']>('show');

  // Layout effect: the spot must go straight to SOLD, without the name showing for a moment first.
  useLayoutEffect(() => {
    if (!s || !enabled) return;
    const all = boughtSpots(s);
    if (!seen.current) { seen.current = new Set(all.map((b) => b.id)); return; }   // page just opened: nothing to replay
    const fresh = all.filter((b) => !seen.current!.has(b.id));
    if (!fresh.length) return;
    fresh.forEach((b) => seen.current!.add(b.id));
    const play = fresh.filter((b) => b.ageSec <= FRESH_SEC && (!s.suppyPin || s.suppyPin === b.level)).sort((a, b) => a.id - b.id);
    if (play.length) setQueue((q) => [...q, ...play.map((b) => b.id)]);
  }, [s, enabled]);

  useEffect(() => {
    if (shown || !queue.length) return;
    // Look the purchases up again: a buyer may have been moved, renamed or removed while waiting.
    const now = new Map(boughtSpots(s).filter((b) => !s.suppyPin || s.suppyPin === b.level).map((b) => [b.id, b]));
    const live = queue.filter((id) => now.has(id));
    if (!live.length) { setQueue([]); return; }
    if (!stage.take('buy')) return;
    const first = now.get(live[0])!;
    const mine = live.map((id) => now.get(id)!).filter((b) => b.buyer === first.buyer && b.level === first.level && b.seq === first.seq);
    const rest = live.filter((id) => !mine.some((b) => b.id === id));
    setQueue(rest);
    setPhase('show');
    setShown({
      ids: mine.map((b) => b.id), buyer: first.buyer, level: first.level, seq: first.seq,
      label: `${first.next ? 'NEXT ' : ''}${first.main ? 'MAIN' : first.level} · ${mine.map((b) => b.name.toUpperCase()).join(' + ')}`,
      speed: rest.length >= QUICK_FROM ? QUICK : NORMAL,
    });
  }, [queue, shown, stage.turn]);

  useEffect(() => {
    if (!shown) return;
    const { show, fly, land } = shown.speed;
    const t = [
      setTimeout(() => setPhase('fly'), show),
      setTimeout(() => setPhase('land'), show + fly),
      setTimeout(() => { setShown(null); stage.release('buy'); }, show + fly + land),
    ];
    return () => t.forEach(clearTimeout);
  }, [shown]);

  return { shown, phase, waiting: new Set([...queue, ...(shown && phase !== 'land' ? shown.ids : [])]) };
}

export function BuyFlash({ state }: { state: BuyFlashState }) {
  const { phase } = state;
  const shown = state.shown!;
  const names = useRef<(HTMLDivElement | null)[]>([]);
  const fit = useRef(1);

  // Sweep in from the left, sized to fit a long name.
  useLayoutEffect(() => {
    const w = names.current[0]?.offsetWidth ?? 0;
    fit.current = w ? Math.min(1, (innerWidth * 0.92) / w) : 1;
    const k = fit.current;
    for (const el of names.current) el?.animate([
      { transform: `translate(-50%, -50%) translateX(-110vw) scale(${k}) skewX(-18deg)`, offset: 0 },
      { transform: `translate(-50%, -50%) translateX(2vw) scale(${k * 1.04}) skewX(6deg)`, offset: 0.75 },
      { transform: `translate(-50%, -50%) scale(${k})`, offset: 1 },
    ], { duration: 420, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'both' });
  }, []);

  // One copy of the name flies into each spot they bought.
  useLayoutEffect(() => {
    if (phase !== 'fly') return;
    shown.ids.forEach((id, i) => {
      const el = names.current[i];
      if (!el) return;
      const spot = document.querySelector(`.so-t[data-buy="${id}"]`)?.getBoundingClientRect();
      const k = fit.current;
      if (!spot) { el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'both' }); return; }   // removed meanwhile
      const at = el.getBoundingClientRect();
      const dx = spot.left + spot.width / 2 - (at.left + at.width / 2);
      const dy = spot.top + spot.height / 2 - (at.top + at.height / 2);
      const small = Math.min(k, (spot.width * 0.85) / el.offsetWidth);
      el.animate([
        { transform: `translate(-50%, -50%) scale(${k})`, offset: 0, easing: 'ease-out' },
        { transform: `translate(-50%, -50%) scale(${k * 1.08})`, offset: 0.2, easing: 'cubic-bezier(.6,0,.9,.6)' },
        { transform: `translate(-50%, -50%) translate(${dx}px, ${dy}px) scale(${small})`, offset: 1 },
      ], { duration: shown.speed.fly - 60, fill: 'both' });   // a little early, so it has arrived when the spot pops
    });
  }, [phase]);

  return (
    <div className={`bf ${phase}`} aria-live="polite">
      <div className="bf-band"><div className="bf-label">{shown.label}</div></div>
      {shown.ids.map((id, i) => <div key={id} ref={(el) => { names.current[i] = el; }} className="bf-name" aria-hidden={i > 0}>{shown.buyer}</div>)}
    </div>
  );
}
