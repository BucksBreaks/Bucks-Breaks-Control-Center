// Hit text rules shared by the server (run log counts) and the web app (hits card).
// Hits are typed as one line per team, separated by commas. A color tag can follow a hit:
// #p paint/custom (purple paper, pink on the card), #m multi (red letters), #c chaser (blue), #n plain.
// A team tag (@BUF) says which team's helmet it was, for the helmets-per-team count of a run.
export type HitColor = 'none' | 'paint' | 'multi' | 'chaser';
export const TAG: Record<HitColor, string> = { none: '#n', paint: '#p', multi: '#m', chaser: '#c' };
export interface Hit { text: string; color: HitColor; explicit: boolean; team?: string }

export function parseHits(raw: string | null | undefined): Hit[] {
  return String(raw ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x0) => {
    let x = x0;
    let team: string | undefined;
    let tag: RegExpMatchArray | null = null;
    // tags at the end, in any order: "@SEA #c" or "#c @SEA"
    for (let i = 0; i < 2; i++) {
      const t = x.match(/\s*@([A-Za-z]{2,3})$/);
      if (t) { team = t[1].toUpperCase(); x = x.slice(0, t.index).trim(); continue; }
      const m = x.match(/\s*#([pmcn])$/i);
      if (m) { tag = m; x = x.slice(0, m.index).trim(); }
    }
    const text = x;
    const withTeam = <T extends object>(h: T) => (team ? { ...h, team } : h);
    if (tag) {
      const c = ({ p: 'paint', m: 'multi', c: 'chaser', n: 'none' } as Record<string, HitColor>)[tag[1].toLowerCase()];
      return withTeam({ text, color: c, explicit: true }) as Hit;
    }
    // Best guess until tapped: paints, customs and 1/1s purple/pink (Bailey, 6 Dec), multi-signed red.
    const u = text.toUpperCase();
    const multi = /\bDUAL\b|\bTRIPLE\b|\bQUAD\b|TEAM SIGN/.test(u) || /[A-Z]\s*\/\s*[A-Z]/.test(u.replace(/1\/1/g, ''));
    const color: HitColor = /\bPAINT\b|\bCUSTOM\b|\b1\/1\b/.test(u) ? 'paint' : multi ? 'multi' : 'none';
    return withTeam({ text, color, explicit: false }) as Hit;
  });
}
export const serializeHits = (hits: Hit[]) => hits.map((h) => `${h.text}${h.team ? ` @${h.team}` : ''}${h.explicit ? ` ${TAG[h.color]}` : ''}`).join(', ');
export const isBlackBag = (h: Hit) => /\*\*\s*BLK/i.test(h.text) || /\bBLK\b/i.test(h.text);
export const isSpeedflex = (h: Hit) => /\bSF\b/i.test(h.text);

/** Run log tally. One hit can count in several (e.g. "Kurt Warner Custom SF" = purple + SF). */
export function tally(hits: Hit[]) {
  const t = { hits: hits.length, black: 0, purple: 0, multi: 0, sf: 0, blue: 0 };
  for (const h of hits) {
    if (isBlackBag(h)) t.black++;
    if (h.color === 'paint') t.purple++;
    if (h.color === 'multi') t.multi++;
    if (isSpeedflex(h)) t.sf++;
    if (h.color === 'chaser') t.blue++;
  }
  return t;
}
