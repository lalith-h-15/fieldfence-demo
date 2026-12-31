// Runs one check (one authenticated GET) and turns it into a minimal, redacted ExecutionResult.
// Every security decision is delegated to @fieldfence/engine; nothing here re-implements a rule.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CONTRACT_VERSION, ENGINE_REVISION, deriveVerdict } from '@fieldfence/contract';
import type { ExecutionResult, OperationalErrorCode, RunSubmission, Verdict } from '@fieldfence/contract';
import { evaluateResponse, isBoplaEligible } from '@fieldfence/engine';
import type { ActualResponse, EvaluationResult, RolePolicy } from '@fieldfence/engine';
import { sha256Hex } from './canonical';
import type { EndpointDef, LoadedConfig } from './config';
import { classifyBola, classifyStatus } from './classify';
import type { Actual } from './classify';
import { containerEvidence, fingerprint, leafEvidence } from './evidence';
import type { EvidenceKey } from './evidence';
import { executeGet } from './http';
import { executionId, executionKey, runId as makeRunId } from './ids';

export interface RunContext {
  baseUrl: string;
  timeoutMs: number;
  maxBodyBytes: number;
  tokens: Record<string, string>;
  policies: Record<string, RolePolicy>;
  runId: string;
  evidenceKey: EvidenceKey;
  fetchImpl?: typeof fetch;
}

const JSON_CT = /^application\/(.*\+)?json(;.*)?$/i; // identical to the frozen isBoplaEligible test
const OP_MESSAGES: Partial<Record<OperationalErrorCode, string>> = {
  INVALID_JSON: 'A 2xx JSON response could not be parsed; BOPLA was not evaluated.',
  AUTH_FAILED: 'The target rejected the agent credentials (401); this check did not test authorization.',
  HTTP_SERVER_ERROR: 'The target returned a 5xx response; the check could not be completed.',
  UNSUPPORTED_STRUCTURE: 'Response structure is unsupported by the extraction contract; BOPLA was not evaluated.',
  SHAPE_MISMATCH_ERROR: 'Response array shape is unsupported or contradicts the shape manifest; BOPLA was not evaluated.',
  MalformedPayloadException: 'Response contains a mixed-type array; BOPLA was not evaluated.',
};
const TRANSPORT_LIKE = new Set<OperationalErrorCode>([
  'TIMEOUT', 'CONNECTION_REFUSED', 'CONNECTION_RESET', 'DNS_FAILURE', 'TLS_FAILURE', 'NETWORK_ERROR',
  'BODY_TOO_LARGE', 'INVALID_JSON', 'AUTH_FAILED', 'UNSUPPORTED_STRUCTURE', 'SHAPE_MISMATCH_ERROR', 'MalformedPayloadException',
]);

export const resolvePolicyKey = (ep: EndpointDef): string | null => (ep.policy_key === undefined ? `${ep.identity}|${ep.path}` : ep.policy_key);

const emptyBopla = (outcome: ExecutionResult['bopla']['outcome']): ExecutionResult['bopla'] =>
  ({ outcome, breaches: [], drift: [], drift_state: 'NO_DRIFT', observations: [], containers: [] });

/** `universe` (optional) = extra property paths to also report when ABSENT. Benchmark replay passes the manifest's listed paths; normal runs don't. */
const MAX_PATH = 300, MAX_OBSERVATIONS = 20000, MAX_CONTAINERS = 5000, MAX_EVIDENCE = 5000; // mirror shortText(300), observations.max(20000), containers.max(5000), evidence.max(5000) in @fieldfence/contract
function unrepresentablePath(ev: EvaluationResult): boolean {
  const bad = (p: string) => p.length < 1 || p.length > MAX_PATH;
  if (ev.decisions.length > MAX_OBSERVATIONS || ev.containers.length > MAX_CONTAINERS) return true;
  return ev.breaches.some(bad) || ev.drift.some(bad) || ev.decisions.some((d) => bad(d.property_path)) || ev.containers.some((c) => bad(c.container_path));
}

export async function runExecution(ep: EndpointDef, ctx: RunContext, universe?: string[]): Promise<ExecutionResult> {
  const started = new Date();
  const policyKey = resolvePolicyKey(ep);
  const key = executionKey({ endpoint_id: ep.id, identity: ep.identity, path: ep.path, policy_key: policyKey });
  const base = {
    execution_id: executionId(ctx.runId, key), execution_key: key, run_id: ctx.runId,
    external_ref: ep.external_ref ?? null, ...(policyKey !== null && policyKey !== `${ep.identity}|${ep.path}` ? { policy_key: policyKey } : {}), endpoint_id: ep.id, identity: ep.identity, method: 'GET' as const,
    path: ep.path, expected_status: ep.expected_status, started_at: started.toISOString(),
  };

  const out = await executeGet({
    baseUrl: ctx.baseUrl, path: ep.path, token: ctx.tokens[ep.identity]!,
    timeoutMs: ctx.timeoutMs, maxBodyBytes: ctx.maxBodyBytes, fetchImpl: ctx.fetchImpl,
  });

  // ---- operational failure: no response obtained. NEVER a pass. ----
  if (out.kind === 'error') {
    const st = classifyStatus({ transportError: true }, ep);
    return {
      ...base, duration_ms: out.durationMs,
      http: { status: null, content_type: null, body_bytes: null, body_fingerprint: null },
      status_result: st.statusResult as ExecutionResult['status_result'],
      bola_result: classifyBola({ transportError: true }, ep),
      bopla: emptyBopla('NOT_RUN'), evidence: [],
      operational_error: { code: out.code, message: out.message },
      verdict: 'OPERATIONAL_ERROR', exit_code: st.exitCode as 3,
    };
  }

  const actualStatus: Actual = { status: out.status };
  const statusClass = classifyStatus(actualStatus, ep);
  const bolaResult = classifyBola(actualStatus, ep);
  const http = {
    status: out.status, content_type: out.contentType ? out.contentType.slice(0, 200) : null,
    body_bytes: out.bytes.byteLength, body_fingerprint: fingerprint(ctx.evidenceKey, out.bytes),
  };

  let opCode: OperationalErrorCode | null = null;
  if (out.status === 401 && ep.expected_status !== 401) opCode = 'AUTH_FAILED';
  else if (out.status >= 500 && out.status < 600 && ep.expected_status < 500) opCode = 'HTTP_SERVER_ERROR';

  // ---- parse the body ONLY if frozen eligibility could apply (2xx, not 204, JSON content type) ----
  let body: unknown;
  let parsed = false;
  const maybeJson = out.status >= 200 && out.status < 300 && out.status !== 204 && JSON_CT.test(out.contentType ?? '');
  if (maybeJson) {
    try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(out.bytes)); parsed = true; }
    catch { opCode = opCode ?? 'INVALID_JSON'; }
  }

  // ---- BOPLA via the frozen engine ----
  let bopla = emptyBopla('NOT_ELIGIBLE');
  let evidence: ExecutionResult['evidence'] = [];
  const response: ActualResponse = { status: out.status, headers: out.contentType ? { 'content-type': out.contentType } : {}, body: parsed ? body : undefined };
  if (maybeJson && !parsed) {
    bopla = emptyBopla('OPERATIONAL_ERROR');
  } else if (isBoplaEligible(response)) {
    const policy = policyKey === null ? undefined : ctx.policies[policyKey];
    if (!policy) {
      bopla = emptyBopla('NOT_CONFIGURED');
    } else {
      let ev: EvaluationResult | null = null;
      // A body nested deep enough to overflow the stack (or any other unexpected failure in the frozen engine) must not crash the whole run.
      try { ev = evaluateResponse({ response, rolePolicy: policy, universe }); } catch { ev = null; }
      if (ev === null) {
        opCode = opCode ?? 'UNSUPPORTED_STRUCTURE';
        bopla = emptyBopla('OPERATIONAL_ERROR');
      } else if (ev.outcome === 'OPERATIONAL_ERROR') {
        opCode = opCode ?? (ev.error_code as OperationalErrorCode);
        bopla = emptyBopla('OPERATIONAL_ERROR');
      } else if (unrepresentablePath(ev)) {
        // A property NAME or COUNT the result contract cannot carry (empty or > 300-char name, > 20 000 fields, > 5 000 containers). Submitting it would make the backend reject the whole run,
        // so a hostile API could block every upload. Fail closed instead: never a PASS, no values, BOPLA reported as not evaluated.
        opCode = opCode ?? 'UNSUPPORTED_STRUCTURE';
        bopla = emptyBopla('OPERATIONAL_ERROR');
      } else {
        bopla = {
          outcome: 'EVALUATED', breaches: ev.breaches, drift: ev.drift, drift_state: ev.drift_state,
          observations: ev.decisions.map((d) => ({ property_path: d.property_path, policy_state: d.policy_state, presence: d.presence, decision: d.decision, leaf_kinds: d.leaf_kinds })),
          containers: ev.containers,
        };
        let evidenceOk = true;
        try {
          evidence = [
            ...ev.decisions.filter((d) => d.presence === 'PRESENT' && (d.decision === 'ALERT_BREACH' || d.decision === 'ALERT_DRIFT')).map((d) => leafEvidence(body, d, ctx.evidenceKey)),
            ...ev.containers.filter((c) => c.result === 'UNREVIEWED_CONTAINER').map((c) => containerEvidence(c.container_path, 'UNREVIEWED', ctx.evidenceKey)),
          ];
        } catch { evidenceOk = false; }
        if (!evidenceOk || evidence.length > MAX_EVIDENCE) { evidence = []; opCode = opCode ?? 'UNSUPPORTED_STRUCTURE'; bopla = emptyBopla('OPERATIONAL_ERROR'); }
      }
    }
  }

  const operational_error = opCode ? { code: opCode, message: OP_MESSAGES[opCode] ?? 'Operational error.' } : null;

  // ---- verdict: a confirmed security finding outranks an operational error; neither is ever "PASS" ----
  const verdictInput = { status_result: statusClass.statusResult as ExecutionResult['status_result'], bola_result: bolaResult, operational_error, bopla, http };
  const verdict: Verdict = deriveVerdict(verdictInput);

  const exits = [statusClass.exitCode];
  if (bopla.breaches.length > 0 || bolaResult === 'BOLA_VIOLATION') exits.push(1);
  if (opCode) exits.push(opCode === 'HTTP_SERVER_ERROR' ? 1 : TRANSPORT_LIKE.has(opCode) ? 3 : 1);
  const exit_code = Math.max(...exits) as 0 | 1 | 3;

  return { ...base, duration_ms: out.durationMs, http, status_result: statusClass.statusResult as ExecutionResult['status_result'], bola_result: bolaResult, bopla, evidence, operational_error, verdict, exit_code };
}

export function engineFingerprint(): string {
  const dir = dirname(require.resolve('@fieldfence/engine/package.json'));
  return sha256Hex(readFileSync(join(dir, 'frozen', 'SHA256SUMS')));
}

export interface RunOptions {
  runLabel: string;
  tokens: Record<string, string>;
  evidenceKey: EvidenceKey;
  fetchImpl?: typeof fetch;
  mode?: 'run' | 'benchmark';
}

export async function runAll(loaded: LoadedConfig, o: RunOptions): Promise<RunSubmission> {
  const { config } = loaded;
  const runId = makeRunId(loaded.configFingerprint, o.runLabel);
  const ctx: RunContext = {
    baseUrl: config.target.base_url, timeoutMs: config.target.timeout_ms, maxBodyBytes: config.target.max_body_bytes,
    tokens: o.tokens, policies: loaded.policies, runId, evidenceKey: o.evidenceKey, fetchImpl: o.fetchImpl,
  };
  const startedAt = new Date().toISOString();
  const targetMeta = config.target.meta_path ? await fetchTargetMeta(config.target.base_url, config.target.meta_path, config.target.timeout_ms, o.fetchImpl) : undefined;
  const results: ExecutionResult[] = [];
  for (const ep of config.endpoints) results.push(await runExecution(ep, ctx)); // sequential: deterministic order, gentle on the target
  return {
    schema_version: CONTRACT_VERSION,
    run: {
      run_id: runId, run_label: o.runLabel, started_at: startedAt, finished_at: new Date().toISOString(),
      config_fingerprint: loaded.configFingerprint, policy_fingerprint: loaded.policyFingerprint,
      engine_revision: ENGINE_REVISION, engine_fingerprint: engineFingerprint(), evidence_key_id: o.evidenceKey.keyId, mode: o.mode ?? 'run', target_origin: new URL(loaded.config.target.base_url).origin, ...(targetMeta ? { target_meta: targetMeta } : {}),
    },
    results,
  };
}

/** Process exit code: the frozen numeric order 3 > 1 > 0. Drift alone is NOT a violation unless asked. */
export function runExitCode(results: ExecutionResult[], failOnDrift = false): 0 | 1 | 3 {
  let code = Math.max(0, ...results.map((r) => r.exit_code));
  if (failOnDrift && results.some((r) => r.bopla.drift_state === 'ALERT_DRIFT')) code = Math.max(code, 1);
  return code as 0 | 1 | 3;
}

export function summarize(results: ExecutionResult[]): Record<Verdict, number> {
  const s: Record<Verdict, number> = { CONFIRMED_BOPLA: 0, BFLA_VIOLATION: 0, BOLA_VIOLATION: 0, OPERATIONAL_ERROR: 0, STATUS_ASSERTION_FAILED: 0, DRIFT: 0, NOT_EVALUATED: 0, PASS: 0 };
  for (const r of results) s[r.verdict]++;
  return s;
}

/** Best-effort, credential-free fetch of the target's self-description. Any failure just omits the label; it never affects verdicts. */
async function fetchTargetMeta(baseUrl: string, path: string, timeoutMs: number, fetchImpl?: typeof fetch): Promise<{ serializer: string; added_fields: string[] } | undefined> {
  try {
    const r = await (fetchImpl ?? fetch)(new URL(path, baseUrl), { redirect: 'manual', signal: AbortSignal.timeout(Math.min(timeoutMs, 3000)), headers: { accept: 'application/json' } });
    if (r.status !== 200) return undefined;
    const j = JSON.parse((await r.text()).slice(0, 20_000)) as { version?: unknown; added_fields?: unknown };
    if (typeof j.version !== 'string' || !/^[A-Za-z0-9._-]{1,32}$/.test(j.version)) return undefined;
    const added = Array.isArray(j.added_fields) ? j.added_fields.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(x)).slice(0, 50) : [];
    return { serializer: j.version, added_fields: added };
  } catch { return undefined; }
}
