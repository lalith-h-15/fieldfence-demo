// Replays the FROZEN manifest through the same runExecution() pipeline as a normal run, against one
// real HTTP target per version, and compares what actually came back with what the manifest declares.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CONTRACT_VERSION, ENGINE_REVISION } from '@fieldfence/contract';
import type { ExecutionResult, RunSubmission } from '@fieldfence/contract';
import { computeConfusionMatrix, evaluateScenarioMetrics, validateManifest } from '@fieldfence/engine';
import type { ConfusionMatrix, MetricRow, RolePolicy } from '@fieldfence/engine';
import { canonicalJson, sha256Hex } from './canonical';
import type { EndpointDef } from './config';
import type { EvidenceKey } from './evidence';
import { engineFingerprint, runExecution } from './run';
import type { RunContext } from './run';
import { runId as makeRunId } from './ids';

interface ManifestProp { property_path: string; policy_state: string; expected_presence: string; expected_decision: string }
export interface ManifestExec {
  execution_id: string; case_id: string; version: 'v1' | 'v2'; endpoint: string; identity: string;
  expected_http_status: number; actual_seeded_status?: number; expected_status_result: string; expected_bola_result: string;
  bopla_properties: ManifestProp[]; expected_drift: 'NO_DRIFT' | 'ALERT_DRIFT';
}

export const defaultManifestPath = (): string => join(dirname(require.resolve('@fieldfence/engine/package.json')), 'frozen', 'manifest.extended.json');

/**
 * Turn a manifest record into a check definition. Only the *intent* of the check is taken from the
 * manifest (which identity, which path, what status is expected, own vs foreign object, function vs
 * object denial). The ACTUAL outcome is never read from it: status/BOLA/BOPLA results come from the live response.
 */
export function endpointFromManifest(x: ManifestExec): EndpointDef {
  const bola = x.expected_bola_result;
  return {
    id: x.execution_id, identity: x.identity, path: x.endpoint, expected_status: x.expected_http_status,
    object_access: bola === 'BOLA_OWNERSHIP_CONFIRMED' ? 'OWN' : bola === 'BOLA_DENIAL_CONFIRMED' || bola === 'BOLA_VIOLATION' ? 'FOREIGN' : 'NOT_APPLICABLE',
    denial_scope: x.expected_status_result === 'BFLA_DENIAL_CONFIRMED' || x.expected_status_result === 'BFLA_VIOLATION' ? 'FUNCTION' : 'OBJECT',
    external_ref: x.execution_id,
  };
}

export interface BenchmarkOptions {
  manifestPath?: string;
  policies: Record<string, RolePolicy>;
  targets: Record<'v1' | 'v2', string>;
  tokens: Record<string, string>;
  evidenceKey: EvidenceKey;
  timeoutMs?: number;
  runLabel: string;
  fetchImpl?: typeof fetch;
}

export interface BenchmarkReport {
  total: number;
  fully_matched: number;
  mismatches: string[];
  whole_response_mismatches: string[];
  property_records_checked: number;
  metrics: ConfusionMatrix;
}

export async function runBenchmark(o: BenchmarkOptions): Promise<{ submission: RunSubmission; report: BenchmarkReport }> {
  const manifest = JSON.parse(readFileSync(o.manifestPath ?? defaultManifestPath(), 'utf-8')) as { executions: ManifestExec[] };
  validateManifest(manifest, manifest.executions.length === 62 ? 'extended' : 'base'); // the frozen validator must accept it first
  const policyFingerprint = sha256Hex(canonicalJson(o.policies));
  const configFingerprint = sha256Hex(canonicalJson({ manifest: manifest.executions.map((x) => x.execution_id), targets: Object.fromEntries(Object.entries(o.targets).map(([k, v]) => [k, new URL(v).origin])), policyFingerprint }));
  const runId = makeRunId(configFingerprint, o.runLabel);
  const startedAt = new Date().toISOString();

  const ctxFor = (v: 'v1' | 'v2'): RunContext => ({
    baseUrl: o.targets[v], timeoutMs: o.timeoutMs ?? 5000, maxBodyBytes: 1024 * 1024, tokens: o.tokens, policies: o.policies,
    runId, evidenceKey: o.evidenceKey, fetchImpl: o.fetchImpl,
  });
  const ctx = { v1: ctxFor('v1'), v2: ctxFor('v2') };

  const results: ExecutionResult[] = [];
  for (const x of manifest.executions) results.push(await runExecution(endpointFromManifest(x), ctx[x.version], x.bopla_properties.map((p) => p.property_path)));

  // ---- compare real outcomes against the manifest ----
  const mismatches: string[] = [];
  let propsChecked = 0;
  const rows: MetricRow[] = [];
  const groups = new Map<string, { breach: Set<string>; drift: Set<string>; result: ExecutionResult }>();
  const byId = new Map(results.map((r) => [r.external_ref!, r]));

  for (const x of manifest.executions) {
    const r = byId.get(x.execution_id)!;
    const bad = (m: string) => mismatches.push(`${x.execution_id}: ${m}`);
    const wantStatus = x.actual_seeded_status ?? x.expected_http_status;
    if (r.http.status !== wantStatus) bad(`HTTP ${r.http.status} != ${wantStatus}`);
    if (r.status_result !== x.expected_status_result) bad(`status_result ${r.status_result} != ${x.expected_status_result}`);
    if (r.bola_result !== x.expected_bola_result) bad(`bola_result ${r.bola_result} != ${x.expected_bola_result}`);
    if (r.operational_error) bad(`unexpected operational error ${r.operational_error.code}`);

    if (x.bopla_properties.length > 0) {
      const listed = new Set(x.bopla_properties.map((p) => p.property_path));
      if (r.bopla.outcome !== 'EVALUATED') bad(`BOPLA outcome ${r.bopla.outcome}`);
      for (const p of x.bopla_properties) {
        propsChecked++;
        const got = r.bopla.observations.find((ob) => ob.property_path === p.property_path);
        if (!got || got.policy_state !== p.policy_state || got.presence !== p.expected_presence || got.decision !== p.expected_decision) {
          bad(`${p.property_path}: got ${got ? `${got.policy_state}/${got.presence}/${got.decision}` : 'no observation'}, want ${p.policy_state}/${p.expected_presence}/${p.expected_decision}`);
        }
      }
      const drift = r.bopla.drift.some((d) => listed.has(d)) ? 'ALERT_DRIFT' : 'NO_DRIFT';
      if (drift !== x.expected_drift) bad(`drift ${drift} != ${x.expected_drift}`);

      const key = `${x.version}|${x.identity}|${x.endpoint}`;
      const g = groups.get(key) ?? { breach: new Set<string>(), drift: new Set<string>(), result: r };
      for (const p of x.bopla_properties) {
        if (p.expected_decision === 'ALERT_BREACH') g.breach.add(p.property_path);
        if (p.expected_decision === 'ALERT_DRIFT') g.drift.add(p.property_path);
      }
      groups.set(key, g);

      const policy = o.policies[`${x.identity}|${x.endpoint}`];
      if (policy && r.bopla.outcome === 'EVALUATED') {
        const universe = [...listed];
        const observed = new Set(r.bopla.observations.filter((ob) => ob.presence === 'PRESENT' && listed.has(ob.property_path)).map((ob) => ob.property_path));
        rows.push(...evaluateScenarioMetrics({ version: x.version, identity: x.identity, endpoint: x.endpoint }, universe, observed, policy, new Set(r.bopla.breaches)));
      }
    }
  }

  // whole-response check: nothing extra, nothing missing, per (version, identity, endpoint)
  const wholeMismatches: string[] = [];
  const sorted = (s: Iterable<string>) => [...s].sort().join(',');
  for (const [key, g] of groups) {
    if (sorted(g.result.bopla.breaches) !== sorted(g.breach)) wholeMismatches.push(`${key}: breaches [${sorted(g.result.bopla.breaches)}] != declared [${sorted(g.breach)}]`);
    if (sorted(g.result.bopla.drift) !== sorted(g.drift)) wholeMismatches.push(`${key}: drift [${sorted(g.result.bopla.drift)}] != declared [${sorted(g.drift)}]`);
  }

  const failedIds = new Set(mismatches.map((m) => m.split(':')[0]));
  const submission: RunSubmission = {
    schema_version: CONTRACT_VERSION,
    run: {
      run_id: runId, run_label: o.runLabel, started_at: startedAt, finished_at: new Date().toISOString(),
      config_fingerprint: configFingerprint, policy_fingerprint: policyFingerprint, engine_revision: ENGINE_REVISION,
      engine_fingerprint: engineFingerprint(), evidence_key_id: o.evidenceKey.keyId, mode: 'benchmark', target_origin: new URL(o.targets.v2).origin,
    },
    results,
  };
  return {
    submission,
    report: {
      total: manifest.executions.length, fully_matched: manifest.executions.length - failedIds.size,
      mismatches, whole_response_mismatches: wholeMismatches, property_records_checked: propsChecked,
      metrics: computeConfusionMatrix(rows),
    },
  };
}
