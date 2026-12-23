// Sends a finished run to the central backend. This module knows ONLY the agent token: target-API
// tokens are never passed here, so they cannot be sent to the backend by construction.
import { MAX_SUBMISSION_BYTES, RunSubmissionSchema, SUBMIT_PATH } from '@fieldfence/contract';
import type { RunSubmission } from '@fieldfence/contract';

export type SubmitFailure = 'INVALID_PAYLOAD' | 'TOO_LARGE' | 'AUTH_REJECTED' | 'REJECTED' | 'UNAVAILABLE';
export class SubmitError extends Error {
  constructor(public readonly kind: SubmitFailure, message: string, public readonly attempts: number) { super(message); }
}

export interface SubmitOptions {
  backendUrl: string;
  agentToken: string;
  timeoutMs: number;
  attempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}
export interface SubmitReceipt { attempts: number; status: number; response: unknown }

const RETRYABLE = (s: number) => s === 408 || s === 429 || (s >= 500 && s <= 599);

export async function submitRun(sub: RunSubmission, o: SubmitOptions): Promise<SubmitReceipt> {
  const checked = RunSubmissionSchema.safeParse(sub);
  if (!checked.success) throw new SubmitError('INVALID_PAYLOAD', 'run does not match the wire contract; refusing to send', 0);
  const payload = JSON.stringify(checked.data);
  if (Buffer.byteLength(payload) > MAX_SUBMISSION_BYTES) throw new SubmitError('TOO_LARGE', 'run exceeds the maximum submission size', 0);

  const url = new URL(SUBMIT_PATH, o.backendUrl);
  const max = o.attempts ?? 4;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const doFetch = o.fetchImpl ?? fetch;
  let lastKind: SubmitFailure = 'UNAVAILABLE';

  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      const res = await doFetch(url, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(o.timeoutMs),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${o.agentToken}`, 'idempotency-key': checked.data.run.run_id },
        body: payload,
      });
      const text = (await res.text()).slice(0, 65536);
      if (res.status >= 200 && res.status < 300) {
        let response: unknown = null;
        try { response = JSON.parse(text); } catch { /* receipt body is informational */ }
        return { attempts: attempt, status: res.status, response };
      }
      if (res.status === 401 || res.status === 403) throw new SubmitError('AUTH_REJECTED', `backend rejected the agent token (HTTP ${res.status}); not retrying`, attempt);
      if (!RETRYABLE(res.status)) throw new SubmitError('REJECTED', `backend rejected the run (HTTP ${res.status}); not retrying`, attempt);
      lastKind = 'UNAVAILABLE';
    } catch (e) {
      if (e instanceof SubmitError) throw e;
      lastKind = 'UNAVAILABLE'; // network error / timeout: safe to retry because the run is idempotent by run_id
    }
    if (attempt < max) await sleep(Math.min((o.baseDelayMs ?? 250) * 2 ** (attempt - 1), 5000));
  }
  throw new SubmitError(lastKind, `backend unavailable after ${max} attempts`, max);
}
