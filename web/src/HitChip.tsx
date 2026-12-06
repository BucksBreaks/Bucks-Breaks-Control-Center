import { useState } from 'react';
import { Hit, HitColor, COLORS, colorClass, toggleColor } from '../../src/hits';

const LABEL: Record<HitColor, string> = { paint: 'Purple', multi: 'Red', chaser: 'Blue' };

/** A hit as a chip. Tap it to open Purple / Red / Blue switches; any mix can be on (e.g. a custom SF on purple and blue paper). */
export function HitChips({ hits, save }: { hits: Hit[]; save: (hits: Hit[]) => void }) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  return (
    <>
      {hits.map((h, j) => (
        <span key={j} className="chipwrap">
          <button className={`hitchip ${colorClass(h)}${openIdx === j ? ' sel' : ''}`} onClick={() => setOpenIdx(openIdx === j ? null : j)}>{h.text}</button>
          {openIdx === j && (
            <span className="chipcolors">
              {COLORS.map((c) => (
                <button key={c} className={`cbtn cb-${c}${h[c] ? ' on' : ''}`} aria-pressed={h[c]} onClick={() => save(toggleColor(hits, j, c))}>{h[c] ? '✓ ' : ''}{LABEL[c]}</button>
              ))}
              <button className="link" onClick={() => setOpenIdx(null)}>done</button>
            </span>
          )}
        </span>
      ))}
    </>
  );
}
