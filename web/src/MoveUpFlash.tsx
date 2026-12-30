import { useEffect, useRef, useState } from 'react';
import type { Stage } from './BuyFlash';

// When a round is finished and its winners move up a level, flash each winner's name across the screen with the
// division they got in the next level (Bailey, 17 Dec). One winner at a time; several cards play one after another.
// Used on the breaker screen and the stream overlay (?flash=0 turns it off). Never says "Suppy" (TikTok flags it).

export type MoveUp = { key: string; buyer: string; from: string; to: string; toMain: boolean; cardNo: number | null; divisions: string[]; ageSec: number };

const SHOW_MS = 5000;   // each winner stays up this long
const FRESH_SEC = 30;   // a move older than this when first seen (page reloaded later) is not replayed

/** `stage` (stream overlay only) makes this and the purchase flash take turns. */
export function MoveUpFlash({ moves, stage }: { moves: MoveUp[] | undefined; stage?: Stage }) {
  const seen = useRef(new Set<string>());
  const [queue, setQueue] = useState<MoveUp[]>([]);
  const [shown, setShown] = useState<MoveUp | null>(null);

  useEffect(() => {
    const fresh = (moves ?? []).filter((m) => !seen.current.has(m.key) && m.ageSec <= FRESH_SEC);
    if (!fresh.length) return;
    fresh.forEach((m) => seen.current.add(m.key));
    setQueue((q) => [...q, ...fresh]);
  }, [moves]);

  useEffect(() => {
    if (shown || !queue.length) return;
    if (stage && !stage.take('move')) return;
    setShown(queue[0]);
    setQueue((q) => q.slice(1));
  }, [queue, shown, stage?.turn]);

  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => { setShown(null); stage?.release('move'); }, SHOW_MS);
    return () => clearTimeout(t);
  }, [shown]);

  if (!shown) return null;
  const to = shown.toMain ? 'MAIN' : shown.to;
  return (
    <div className="mu-flash" key={shown.key} aria-live="polite">
      <div className="mu-band">
        <div className="mu-top">{shown.from} WINNER{shown.cardNo ? ` · CARD ${shown.cardNo}` : ''} · MOVES UP TO <b>{to}</b></div>
        <div className="mu-name">{shown.buyer}</div>
        <div className="mu-divs">{shown.divisions.map((d) => <span key={d} className="mu-div">{to} · {d.toUpperCase()}</span>)}</div>
      </div>
    </div>
  );
}
