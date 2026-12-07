// Giveaway wheel layout, shared by the web app (and tested in Node).

/**
 * One slice per entry, shuffled so a person's entries are spread around the wheel instead of one block
 * (Bailey, 7 Dec). Each person's entries land one in each equal stretch of the wheel, at a random spot within it, and the people are
 * interleaved at random. Only the look: the winner is still drawn on the server, weighted by entries.
 */
export function shuffleEntries(pool: { name: string; entries: number }[], rnd: () => number = Math.random): string[] {
  const keyed: { name: string; key: number; tie: number }[] = [];
  for (const p of pool) {
    const n = Math.max(0, Math.floor(p.entries));
    for (let j = 0; j < n; j++) keyed.push({ name: p.name, key: (j + rnd()) / n, tie: rnd() });
  }
  keyed.sort((a, b) => a.key - b.key || a.tie - b.tie);
  // start the wheel at a random point so the order is not always the same
  const out = keyed.map((k) => k.name);
  const cut = out.length ? Math.floor(rnd() * out.length) : 0;
  return [...out.slice(cut), ...out.slice(0, cut)];
}
