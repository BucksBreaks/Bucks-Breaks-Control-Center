// Hit text rules shared by the server (run log counts) and the web app (hits card).
// Hits are typed as one line per team, separated by commas. A color tag can follow a hit, and colors combine:
// #p paint/custom (purple paper, pink on the card), #m multi (red letters), #c chaser (blue), #n plain.
// "#pc" = purple and blue paper (e.g. a custom SF chaser), "#pm" = a multi-signed custom, and so on.
// A team tag (@BUF) says which team's helmet it was, for the helmets-per-team count of a run.
// A run tag (~R7) says which case run the helmet came from, when a split break opens boxes from two runs.
export type HitColor = 'paint' | 'multi' | 'chaser';
export const COLORS: HitColor[] = ['paint', 'multi', 'chaser'];
const LETTER: Record<HitColor, string> = { paint: 'p', multi: 'm', chaser: 'c' };
export interface Hit { text: string; paint: boolean; multi: boolean; chaser: boolean; explicit: boolean; team?: string; run?: number }

export function parseHits(raw: string | null | undefined): Hit[] {
  return String(raw ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x0) => {
    let x = x0;
    let team: string | undefined;
    let run: number | undefined;
    let tag: string | null = null;
    // tags at the end, in any order: "@SEA #c", "#pc @SEA" or "@SEA ~R7 #c"
    for (let i = 0; i < 3; i++) {
      const r = x.match(/\s*~R(\d{1,9})$/i);
      if (r) { run = Number(r[1]); x = x.slice(0, r.index).trim(); continue; }
      const t = x.match(/\s*@([A-Za-z]{2,3})$/);
      if (t) { team = t[1].toUpperCase(); x = x.slice(0, t.index).trim(); continue; }
      const m = x.match(/\s*#([pmcn]{1,4})$/i);
      if (m) { tag = m[1].toLowerCase(); x = x.slice(0, m.index).trim(); }
    }
    const text = x;
    const withTeam = (h: Hit): Hit => ({ ...h, ...(team ? { team } : {}), ...(run ? { run } : {}) });
    if (tag !== null) {
      return withTeam({ text, paint: tag.includes('p'), multi: tag.includes('m'), chaser: tag.includes('c'), explicit: true });
    }
    // Best guess until tapped: paints, customs and 1/1s purple/pink (Bailey, 6 Dec), multi-signed red. Both can be true.
    const u = text.toUpperCase();
    const multi = /\bDUAL\b|\bTRIPLE\b|\bQUAD\b|TEAM SIGN/.test(u) || /[A-Z]\s*\/\s*[A-Z]/.test(u.replace(/1\/1/g, ''));
    const paint = /\bPAINT\b|\bCUSTOM\b|\b1\/1\b/.test(u);
    return withTeam({ text, paint, multi, chaser: false, explicit: false });
  });
}
export const tagOf = (h: Hit) => '#' + (COLORS.filter((c) => h[c]).map((c) => LETTER[c]).join('') || 'n');
export const serializeHits = (hits: Hit[]) => hits.map((h) => `${h.text}${h.team ? ` @${h.team}` : ''}${h.run ? ` ~R${h.run}` : ''}${h.explicit ? ` ${tagOf(h)}` : ''}`).join(', ');
/** Turns one color of one hit on or off; the other colors stay as they are. */
export const toggleColor = (hits: Hit[], j: number, c: HitColor) => hits.map((h, i) => (i === j ? { ...h, [c]: !h[c], explicit: true } : h));
export const colorClass = (h: Hit) => COLORS.filter((c) => h[c]).map((c) => `c-${c}`).join(' ') || 'c-none';
export const isBlackBag = (h: Hit) => /\*\*\s*BLK/i.test(h.text) || /\bBLK\b/i.test(h.text);
export const isSpeedflex = (h: Hit) => /\bSF\b/i.test(h.text);

/** Run log tally. One hit can count in several (e.g. "Drew Brees Custom SF" with purple and blue paper = purple + blue + SF). */
export function tally(hits: Hit[]) {
  const t = { hits: hits.length, black: 0, purple: 0, multi: 0, sf: 0, blue: 0 };
  for (const h of hits) {
    if (isBlackBag(h)) t.black++;
    if (h.paint) t.purple++;
    if (h.multi) t.multi++;
    if (isSpeedflex(h)) t.sf++;
    if (h.chaser) t.blue++;
  }
  return t;
}
