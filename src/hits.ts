// Hit text rules shared by the server (run log counts) and the web app (hits card).
// Hits are typed as one line per team, separated by commas. A color tag can follow a hit:
// #p paint/custom (purple paper, pink on the card), #m multi (red letters), #c chaser (blue), #n plain.
export type HitColor = 'none' | 'paint' | 'multi' | 'chaser';
export const TAG: Record<HitColor, string> = { none: '#n', paint: '#p', multi: '#m', chaser: '#c' };
export interface Hit { text: string; color: HitColor; explicit: boolean }

export function parseHits(raw: string | null | undefined): Hit[] {
  return String(raw ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/\s*#([pmcn])$/i);
    const text = m ? x.slice(0, m.index).trim() : x;
    if (m) {
      const c = ({ p: 'paint', m: 'multi', c: 'chaser', n: 'none' } as Record<string, HitColor>)[m[1].toLowerCase()];
      return { text, color: c, explicit: true };
    }
    // Best guess until tapped: paints, customs and 1/1s purple/pink (Bailey, 6 Dec), multi-signed red.
    const u = text.toUpperCase();
    const multi = /\bDUAL\b|\bTRIPLE\b|\bQUAD\b|TEAM SIGN/.test(u) || /[A-Z]\s*\/\s*[A-Z]/.test(u.replace(/1\/1/g, ''));
    const color: HitColor = /\bPAINT\b|\bCUSTOM\b|\b1\/1\b/.test(u) ? 'paint' : multi ? 'multi' : 'none';
    return { text, color, explicit: false };
  });
}
export const serializeHits = (hits: Hit[]) => hits.map((h) => (h.explicit ? `${h.text} ${TAG[h.color]}` : h.text)).join(', ');
export const isBlackBag = (h: Hit) => /\*\*\s*BLK/i.test(h.text) || /\bBLK\b/i.test(h.text);
export const isSpeedflex = (h: Hit) => /\bSF\b/i.test(h.text);

/** Run log tally. One hit can count in several (e.g. "Kurt Warner Custom SF" = purple + SF). */
export function tally(hits: Hit[]) {
  const t = { hits: hits.length, black: 0, purple: 0, sf: 0, blue: 0 };
  for (const h of hits) {
    if (isBlackBag(h)) t.black++;
    if (h.color === 'paint') t.purple++;
    if (isSpeedflex(h)) t.sf++;
    if (h.color === 'chaser') t.blue++;
  }
  return t;
}
