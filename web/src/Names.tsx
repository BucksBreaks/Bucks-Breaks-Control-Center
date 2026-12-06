import { createContext, useContext } from 'react';
// Buyer name help: every buyer box suggests names already seen (TikTok usernames, credit holders, earlier buyers),
// so a username can be picked instead of typed, and credit lines up with the right person.

export const keyOf = (name: string) => String(name ?? '').trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ');
const loose = (name: string) => keyOf(name).replace(/[^a-z0-9]/g, '');

function distance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** One shared list for all buyer boxes (input list="buyers"). People with credit come first, showing their balance. */
export function BuyerList({ s }: { s: any }) {
  const credit = new Map<string, number>((s?.credits ?? []).map((c: any) => [c.buyer_key, Number(c.balance)]));
  const seen = new Set<string>();
  const names: string[] = [];
  for (const c of s?.credits ?? []) if (!seen.has(c.buyer_key)) { seen.add(c.buyer_key); names.push(c.buyer); }
  for (const n of s?.names ?? []) { const k = keyOf(n); if (k && !seen.has(k)) { seen.add(k); names.push(n); } }
  return (
    <datalist id="buyers">
      {names.map((n) => { const b = credit.get(keyOf(n)); return <option key={keyOf(n)} value={n}>{b ? `credit $${b.toFixed(2)}` : ''}</option>; })}
    </datalist>
  );
}

/** Credit holders whose name is close to what was typed (case, @, spaces, _ . -, or 1-2 letters off). */
export function closeCreditNames(s: any, typed: string): { buyer: string; balance: number }[] {
  const k = keyOf(typed), l = loose(typed);
  if (!l) return [];
  return (s?.credits ?? [])
    .filter((c: any) => Number(c.balance) > 0 && c.buyer_key !== k)
    .filter((c: any) => { const cl = loose(c.buyer); return cl === l || (l.length >= 3 && (cl.startsWith(l) || cl.includes(l))) || (l.length >= 4 && distance(cl, l) <= 2); })
    .slice(0, 3)
    .map((c: any) => ({ buyer: c.buyer, balance: Number(c.balance) }));
}

/** Under a buyer box when paying with credit: their balance, or "no credit under this name" with near matches to tap. */
export function CreditCheck({ s, name, onPick }: { s: any; name: string; onPick?: (n: string) => void }) {
  if (!name.trim()) return null;
  const mine = (s?.credits ?? []).find((c: any) => c.buyer_key === keyOf(name));
  if (mine && Number(mine.balance) > 0) return <span className="okc creditcheck">Credit ${Number(mine.balance).toFixed(2)}</span>;
  const close = closeCreditNames(s, name);
  return (
    <span className="neg creditcheck">
      No credit under “{name.trim()}”.
      {close.length > 0 && <> Did you mean {close.map((c, i) => <span key={c.buyer}>{i > 0 && ' or '}{onPick ? <button className="link" onClick={() => onPick(c.buyer)}>{c.buyer} (${c.balance.toFixed(2)})</button> : <b>{c.buyer} (${c.balance.toFixed(2)})</b>}</span>)}?</>}
    </span>
  );
}

/** The console state, for boxes deep in the board that need the name list or balances. */
export const StateCtx = createContext<any>(null);
export const useConsoleState = () => useContext(StateCtx);
