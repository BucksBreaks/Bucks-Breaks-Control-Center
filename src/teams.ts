// The 32 NFL teams, in the same order and with the same codes as the stream overlay (bucksbreaksoverlay teams.html).
export interface Team { abbr: string; name: string; city: string; division: string; aliases: string[] }

const T = (abbr: string, city: string, name: string, division: string, ...aliases: string[]): Team => ({ abbr, city, name, division, aliases });

export const TEAMS: Team[] = [
  T('BUF', 'Buffalo', 'Bills', 'AFC East'),
  T('MIA', 'Miami', 'Dolphins', 'AFC East', 'fins', 'dophins'),
  T('NE', 'New England', 'Patriots', 'AFC East', 'pats'),
  T('NYJ', 'New York', 'Jets', 'AFC East'),
  T('BAL', 'Baltimore', 'Ravens', 'AFC North', 'raven'),
  T('CIN', 'Cincinnati', 'Bengals', 'AFC North'),
  T('CLE', 'Cleveland', 'Browns', 'AFC North'),
  T('PIT', 'Pittsburgh', 'Steelers', 'AFC North'),
  T('HOU', 'Houston', 'Texans', 'AFC South'),
  T('IND', 'Indianapolis', 'Colts', 'AFC South'),
  T('JAX', 'Jacksonville', 'Jaguars', 'AFC South', 'jags'),
  T('TEN', 'Tennessee', 'Titans', 'AFC South'),
  T('DEN', 'Denver', 'Broncos', 'AFC West'),
  T('KC', 'Kansas City', 'Chiefs', 'AFC West', 'cheifs'),
  T('LV', 'Las Vegas', 'Raiders', 'AFC West'),
  T('LAC', 'Los Angeles', 'Chargers', 'AFC West', 'bolts'),
  T('DAL', 'Dallas', 'Cowboys', 'NFC East'),
  T('NYG', 'New York', 'Giants', 'NFC East'),
  T('PHI', 'Philadelphia', 'Eagles', 'NFC East'),
  T('WAS', 'Washington', 'Commanders', 'NFC East'),
  T('CHI', 'Chicago', 'Bears', 'NFC North'),
  T('DET', 'Detroit', 'Lions', 'NFC North'),
  T('GB', 'Green Bay', 'Packers', 'NFC North'),
  T('MIN', 'Minnesota', 'Vikings', 'NFC North'),
  T('ATL', 'Atlanta', 'Falcons', 'NFC South'),
  T('CAR', 'Carolina', 'Panthers', 'NFC South'),
  T('NO', 'New Orleans', 'Saints', 'NFC South'),
  T('TB', 'Tampa Bay', 'Buccaneers', 'NFC South', 'buccs', 'bucs'),
  T('ARI', 'Arizona', 'Cardinals', 'NFC West', 'cards'),
  T('LAR', 'Los Angeles', 'Rams', 'NFC West'),
  T('SF', 'San Francisco', '49ers', 'NFC West', 'niners'),
  T('SEA', 'Seattle', 'Seahawks', 'NFC West'),
];

export const TEAM_BY_ABBR = new Map(TEAMS.map((t) => [t.abbr, t]));

/** Other short codes people type for a team, besides the overlay's own (JAC for JAX, WSH for WAS…). */
const ALT_ABBRS: Record<string, string[]> = { JAX: ['jac'], WAS: ['wsh'], LV: ['lvr', 'oak'], ARI: ['arz'], SF: ['sfo'], GB: ['gnb'], KC: ['kan'], NE: ['nwe'], NO: ['nor'], TB: ['tam'] };
const codes = (t: Team) => [t.abbr.toLowerCase(), ...(ALT_ABBRS[t.abbr] ?? [])];

const words = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

/**
 * Which team a TikTok variant name refers to ("Bills", "Buffalo Bills", "BUF", "Cheifs"…).
 * Returns null when it matches no team or more than one, so a wrong guess is never made.
 */
export function matchTeam(variantName: string): Team | null {
  const w = words(variantName);
  if (!w.length) return null;
  const joined = w.join(' ');
  const hits = new Set<Team>();
  for (const t of TEAMS) {
    const keys = [t.name, ...t.aliases].map((k) => k.toLowerCase());
    if (keys.some((k) => w.includes(k))) hits.add(t);
    // A team code on its own ("GB") or leading the text ("GB Jordan Love"); never mid-text, where "SF" means speedflex.
    if (codes(t).includes(w[0])) hits.add(t);
    // "Washington", "Green Bay" etc. on their own (cities shared by two teams never match on city alone)
    const sharedCity = TEAMS.filter((o) => o.city === t.city).length > 1;
    if (!sharedCity && joined === t.city.toLowerCase()) hits.add(t);
  }
  return hits.size === 1 ? [...hits][0] : null;
}
