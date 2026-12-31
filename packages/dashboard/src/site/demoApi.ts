// Client for the PUBLIC demo API. Separate from ../api.ts on purpose: it never sends the dashboard session semantics
// and a 401 here can never sign anybody out (the public API has no 401).
export class DemoError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
const BASE = '/api/public/v1';

async function call<T>(path: string, method: 'GET' | 'POST' = 'GET', signal?: AbortSignal, keepalive = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, { method, signal, keepalive, credentials: 'omit', headers: { accept: 'application/json', ...(method === 'POST' ? { 'content-type': 'application/json', 'x-fieldfence-csrf': '1' } : {}) }, body: method === 'POST' ? '{}' : undefined });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new DemoError(0, 'NETWORK', 'Cannot reach the FieldFence server.');
  }
  const text = await res.text(); let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) { const e = (data as { error?: { code?: string; message?: string } } | null)?.error; throw new DemoError(res.status, e?.code ?? 'HTTP_' + res.status, e?.message ?? `Request failed (${res.status}).`); }
  return data as T;
}

export type Level = 'info' | 'ok' | 'fail' | 'sim';
export type NodeId = 'identity' | 'api' | 'agent' | 'policy' | 'backend' | 'ci';
export type EdgeId = 'creds' | 'req' | 'res' | 'eval' | 'verdict' | 'submit' | 'gate';
export interface DemoEvent { seq: number; t: string; level: Level; stage: string; msg: string; actor: NodeId; edge?: EdgeId }
export interface Observation { property_path: string; policy_state: string; presence: string; decision: string }
export interface Check {
  endpoint_id: string; identity: string; method: 'GET'; path: string; expected_status: number; http_status: number | null; duration_ms: number;
  verdict: string; exit_code: number; status_result: string; bola_result: string; bopla_outcome: string;
  breaches: string[]; drift: string[]; observations: Observation[]; body: unknown;
}
export interface DiffLine { depth: number; text: string; kind: 'same' | 'added' | 'removed' | 'changed'; path: string }
export interface PipelineNode { id: string; label: string; real: boolean; state: 'passed' | 'failed' | 'blocked' | 'skipped'; detail: string }
export interface Finding { id: number; class: string; category: string; severity: string; identity: string; endpoint_id: string; path: string; property_path: string; policy_state: string; presence: string; explanation: string; active: boolean; evidence: Record<string, unknown> | null }
export interface Stage {
  id: string; index: number; title: string; simulated: boolean; summary: string; finished_at: string; kind: 'scan' | 'change' | 'findings' | 'gate';
  results?: Check[]; counts?: Record<string, number>; exit_code?: number; run_id?: string; policy_fingerprint?: string;
  backend?: { verified?: boolean; findings_active?: number; findings_resolved?: number };
  code_diff?: { kind: 'ctx' | 'add' | 'del'; text: string }[]; request?: { method: string; path: string; identity: string }; http_status?: number;
  before?: unknown; after?: unknown; json_diff?: DiffLine[]; added?: string[]; removed?: string[];
  findings?: Finding[]; backend_checked?: string;
  status?: 'passed' | 'failed'; pipeline?: PipelineNode[]; command?: string; disclosure?: string;
  gate?: { status: 'passed' | 'failed'; pipeline: PipelineNode[] }; resolved?: Finding[];
}
export interface RunSnapshot { id: string; next_stage: string | null; complete: boolean; failed: boolean; stages: Stage[]; events: DemoEvent[]; expires_at: string }
export interface Manifest { stages: { id: string; title: string; simulated: boolean; summary: string }[]; disclosure: { real: string[]; simulated: string[]; data: string }; limits: { idle_minutes: number; max_concurrent_runs: number } }

export const demoApi = {
  manifest: (s?: AbortSignal) => call<Manifest>('/demo', 'GET', s),
  start: () => call<{ run: RunSnapshot }>('/demo/runs', 'POST'),
  snapshot: (id: string, s?: AbortSignal) => call<{ run: RunSnapshot }>(`/demo/runs/${id}`, 'GET', s),
  advance: (id: string) => call<{ stage: Stage; events: DemoEvent[]; next_stage: string | null; complete: boolean }>(`/demo/runs/${id}/advance`, 'POST'),
  reset: (id: string, keepalive = false) => call<{ ok: boolean }>(`/demo/runs/${id}/reset`, 'POST', undefined, keepalive),
};
