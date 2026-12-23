// Thin fetch wrapper. Cookies carry the session (HttpOnly, never readable here). State-changing calls add the CSRF header the backend requires.
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const BASE = '/api/v1';

export async function api<T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = init.method ?? 'GET';
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method, credentials: 'same-origin', signal: init.signal,
      headers: { accept: 'application/json', ...(method === 'POST' ? { 'content-type': 'application/json', 'x-fieldfence-csrf': '1' } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', 'Cannot reach the FieldFence backend.');
  }
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 401) window.dispatchEvent(new CustomEvent('fieldfence:unauthenticated'));
    throw new ApiError(res.status, err?.code ?? 'HTTP_' + res.status, err?.message ?? `Request failed (${res.status}).`);
  }
  return data as T;
}

export const qs = (o: Record<string, string | number | undefined | null>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? '?' + s : '';
};
