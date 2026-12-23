// The ONLY place the agent talks to the target API. Hardened on purpose:
//   * hard timeout covering connect + headers + body
//   * body size cap (declared Content-Length AND streamed bytes)
//   * redirects are never followed (a redirect could carry the bearer token to another host)
//   * errors are mapped to fixed codes/messages; raw library error text never reaches results
import type { OperationalErrorCode } from '@fieldfence/contract';

export type HttpOutcome =
  | { kind: 'response'; status: number; contentType: string | null; bytes: Uint8Array; durationMs: number }
  | { kind: 'error'; code: OperationalErrorCode; message: string; durationMs: number };

const MESSAGES: Partial<Record<OperationalErrorCode, string>> = {
  TIMEOUT: 'Request exceeded the configured timeout; no result was obtained.',
  CONNECTION_REFUSED: 'Connection refused by the target; no result was obtained.',
  CONNECTION_RESET: 'Connection was reset or closed before a complete response; no result was obtained.',
  DNS_FAILURE: 'Target host name could not be resolved; no result was obtained.',
  TLS_FAILURE: 'TLS handshake or certificate verification failed; no result was obtained.',
  NETWORK_ERROR: 'Network error while contacting the target; no result was obtained.',
  BODY_TOO_LARGE: 'Response body exceeded the configured size limit and was discarded.',
};

interface ErrLike { name?: string; code?: string; cause?: unknown; errors?: unknown[] }

/** Walk the error/cause chain (undici wraps socket errors in TypeError("fetch failed")). */
function codesIn(e: unknown, depth = 0, acc: string[] = []): string[] {
  if (!e || typeof e !== 'object' || depth > 5) return acc;
  const x = e as ErrLike;
  if (x.name) acc.push(x.name);
  if (x.code) acc.push(x.code);
  if (x.cause) codesIn(x.cause, depth + 1, acc);
  if (Array.isArray(x.errors)) for (const sub of x.errors) codesIn(sub, depth + 1, acc);
  return acc;
}

export function classifyFetchError(e: unknown): OperationalErrorCode {
  const c = codesIn(e);
  const has = (...k: string[]) => k.some((x) => c.includes(x));
  if (has('TimeoutError', 'AbortError', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ETIMEDOUT')) return 'TIMEOUT';
  if (has('ECONNREFUSED')) return 'CONNECTION_REFUSED';
  if (has('ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_ABORTED', 'ERR_STREAM_PREMATURE_CLOSE')) return 'CONNECTION_RESET';
  if (has('ENOTFOUND', 'EAI_AGAIN')) return 'DNS_FAILURE';
  if (c.some((x) => /^(CERT_|ERR_TLS|DEPTH_ZERO|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_SSL)/.test(x))) return 'TLS_FAILURE';
  return 'NETWORK_ERROR';
}

export interface GetOptions {
  baseUrl: string;
  path: string;
  token: string;
  timeoutMs: number;
  maxBodyBytes: number;
  fetchImpl?: typeof fetch;
}

export async function executeGet(o: GetOptions): Promise<HttpOutcome> {
  const t0 = performance.now();
  const done = (): number => Math.round(performance.now() - t0);
  const fail = (code: OperationalErrorCode): HttpOutcome => ({ kind: 'error', code, message: MESSAGES[code] ?? 'Request failed.', durationMs: done() });

  const base = new URL(o.baseUrl);
  const url = new URL(o.path, base);
  if (url.origin !== base.origin) return fail('NETWORK_ERROR'); // defence in depth: never send the token elsewhere
  const signal = AbortSignal.timeout(o.timeoutMs);
  const doFetch = o.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await doFetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers: { authorization: `Bearer ${o.token}`, accept: 'application/json' },
    });
  } catch (e) {
    return fail(classifyFetchError(e));
  }

  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > o.maxBodyBytes) {
    await res.body?.cancel().catch(() => undefined);
    return fail('BODY_TOO_LARGE');
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done: finished, value } = await reader.read();
        if (finished) break;
        total += value.byteLength;
        if (total > o.maxBodyBytes) { await reader.cancel().catch(() => undefined); return fail('BODY_TOO_LARGE'); }
        chunks.push(value);
      }
    }
  } catch (e) {
    return fail(classifyFetchError(e));
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
  return { kind: 'response', status: res.status, contentType: res.headers.get('content-type'), bytes, durationMs: done() };
}
