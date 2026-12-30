export class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(json?.error ?? `Request failed (${res.status})`, res.status);
  return json as T;
}

/** Wraps a refresh so calls never overlap: calls made while one runs share a single follow-up run. */
export function coalesced(fn: () => unknown): () => Promise<void> {
  let current: Promise<void> | null = null, queued: Promise<void> | null = null;
  const start = (): Promise<void> => {
    current = (async () => { try { await fn(); } catch { /* the caller shows its own errors */ } })().finally(() => { current = null; });
    return current;
  };
  return () => {
    if (!current) return start();
    queued ??= current.then(() => { queued = null; return start(); });
    return queued;
  };
}

/**
 * Keeps data fresh: server push (SSE) plus a 5-second safety refresh.
 * A burst of changes (several orders, a pluck, a stock pull) becomes one refresh: at most one runs at a time,
 * and changes that arrive meanwhile cause exactly one more right after. onChange may return a promise for its loads.
 */
export function subscribe(eventsUrl: string, onChange: () => unknown): () => void {
  let es: EventSource | null = null;
  let closed = false;
  let busy = false, again = false, lastRun = 0;
  const run = async () => {
    if (closed) return;
    if (busy) { again = true; return; }
    busy = true; lastRun = Date.now();
    try { await onChange(); } catch { /* the caller shows its own errors */ }
    finally {
      busy = false;
      if (again) { again = false; void run(); }
    }
  };
  const open = () => {
    if (closed) return;
    es = new EventSource(eventsUrl);
    es.onmessage = () => void run();
    es.onerror = () => { es?.close(); setTimeout(open, 2000); };
  };
  open();
  // Safety refresh only when nothing refreshed the screen for 5 s.
  const timer = setInterval(() => { if (Date.now() - lastRun >= 4500) void run(); }, 5000);
  return () => { closed = true; es?.close(); clearInterval(timer); };
}
