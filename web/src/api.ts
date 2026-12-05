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

/** Keeps data fresh: server push (SSE) plus a 5-second safety refresh. */
export function subscribe(eventsUrl: string, onChange: () => void): () => void {
  let es: EventSource | null = null;
  let closed = false;
  const open = () => {
    if (closed) return;
    es = new EventSource(eventsUrl);
    es.onmessage = () => onChange();
    es.onerror = () => { es?.close(); setTimeout(open, 2000); };
  };
  open();
  const timer = setInterval(onChange, 5000);
  return () => { closed = true; es?.close(); clearInterval(timer); };
}
