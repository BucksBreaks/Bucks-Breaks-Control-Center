// Feeder format "a-b-c[-d-e]": each non-zero number is one card; the number is how many
// downstream spots that card's winner receives. Example 1-1-2 = 3 cards, last winner gets 2 spots.
export interface ParsedFormat { label: string; cardAwards: number[]; totalAwards: number }

export function parseFeederFormat(text: string): ParsedFormat {
  const t = String(text ?? '').trim();
  if (!/^\d+(\s*[-–—]\s*\d+){0,4}$/.test(t)) throw new UserError(`"${t}" isn't a valid format. Use numbers like 1-1-1 or 1-1-0.`);
  const parts = t.split(/\s*[-–—]\s*/).map(Number);
  const cardAwards = parts.filter((n) => n > 0);
  const totalAwards = cardAwards.reduce((a, b) => a + b, 0);
  if (cardAwards.length === 0) throw new UserError('A format needs at least one winner.');
  if (cardAwards.length > 5) throw new UserError('At most 5 cards per round.');
  if (totalAwards > 8) throw new UserError('A round can award at most 8 spots.');
  return { label: parts.join('-'), cardAwards, totalAwards };
}

// Main (final level) format = number of winners, 1 to 8.
export function parseMainFormat(text: string): { label: string; winners: number } {
  const n = Number(String(text ?? '').trim().replace(/[^0-9]/g, '') || NaN);
  if (!Number.isInteger(n) || n < 1 || n > 8) throw new UserError('Main needs between 1 and 8 winners.');
  return { label: String(n), winners: n };
}

/** Suggest the next feeder format from the downstream spots still free. */
export function suggestFormat(freeDownstream: number): string | null {
  if (freeDownstream >= 3) return '1-1-1';
  if (freeDownstream === 2) return '1-1-0';
  if (freeDownstream === 1) return '1-0-0';
  return null;
}

/** An error whose message is safe and helpful to show an operator. */
export class UserError extends Error {
  constructor(message: string, public status = 400) { super(message); this.name = 'UserError'; }
}
