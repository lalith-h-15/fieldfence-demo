// The backend never trusts an agent's classification. Every submitted result is re-checked against the frozen decision
// rules (packages/engine `decide`, which mirrors the frozen matrix) and against the shared verdict derivation.
// A submission that contradicts itself is rejected as a whole.
import { deriveVerdict } from '@fieldfence/contract';
import type { ExecutionResult, RunSubmission } from '@fieldfence/contract';
import { decide } from '@fieldfence/engine';

// Multiset equality in O(n log n): sort each side ONCE. (The original re-sorted b for every element, which is O(n^2 log n):
// ~14.6 s of blocked event loop for a schema-valid 20,000-observation submission.)
const same = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false;
  const x = [...a].sort(); const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
};
const SLACK_MS = 5 * 60_000;

export function checkResult(r: ExecutionResult): string[] {
  const p: string[] = [];
  const id = r.execution_id;
  const b = r.bopla;

  // 1. every observation's decision must be exactly what the frozen matrix says for (policy_state, presence)
  for (const o of b.observations) {
    if (o.decision !== decide(o.policy_state, o.presence)) p.push(`${id}: observation "${o.property_path}" claims ${o.decision} but ${o.policy_state}+${o.presence} is ${decide(o.policy_state, o.presence)}`);
  }
  const paths = b.observations.map((o) => o.property_path);
  if (new Set(paths).size !== paths.length) p.push(`${id}: duplicate observation paths`);

  // 2. the summary lists must be exactly what the observations/containers imply
  const breaches = b.observations.filter((o) => o.decision === 'ALERT_BREACH').map((o) => o.property_path);
  const drift = [
    ...b.observations.filter((o) => o.decision === 'ALERT_DRIFT').map((o) => o.property_path),
    ...b.containers.filter((c) => c.result === 'UNREVIEWED_CONTAINER').map((c) => c.container_path),
  ];
  if (!same(b.breaches, breaches)) p.push(`${id}: breaches list does not match the observations`);
  if (!same(b.drift, drift)) p.push(`${id}: drift list does not match the observations/containers`);
  if ((b.drift.length > 0) !== (b.drift_state === 'ALERT_DRIFT')) p.push(`${id}: drift_state does not match the drift list`);

  // 3. BOPLA inspects the ACTUAL status only: 2xx and not 204. Anything else must have no BOPLA results.
  const s = r.http.status;
  const eligibleStatus = s !== null && s >= 200 && s < 300 && s !== 204;
  const hasBopla = b.outcome === 'EVALUATED';
  if (hasBopla && !eligibleStatus) p.push(`${id}: BOPLA marked EVALUATED for actual status ${s ?? 'none'}; only actual 2xx (not 204) responses are inspected`);
  if (!hasBopla && (b.observations.length || b.containers.length || b.breaches.length || b.drift.length)) p.push(`${id}: BOPLA results present although outcome is ${b.outcome}`);
  if (s === null) {
    if (!r.operational_error) p.push(`${id}: no HTTP status but no operational error`);
    if (b.outcome !== 'NOT_RUN') p.push(`${id}: no HTTP status requires bopla.outcome NOT_RUN`);
    if (r.status_result !== 'TRANSPORT_ERROR') p.push(`${id}: no HTTP status requires status_result TRANSPORT_ERROR`);
  } else if (r.status_result === 'TRANSPORT_ERROR') p.push(`${id}: TRANSPORT_ERROR with an HTTP status`);
  if (r.operational_error?.code === 'HTTP_SERVER_ERROR' && !(s !== null && s >= 500)) p.push(`${id}: HTTP_SERVER_ERROR requires a 5xx status`);
  if (s !== null && s >= 500 && r.status_result !== 'HTTP_SERVER_ERROR' && r.status_result !== 'BFLA_VIOLATION' && r.status_result !== 'STATUS_ASSERTION_FAILED') {
    p.push(`${id}: a 5xx response cannot be classified ${r.status_result}`);
  }

  // 4. evidence is exactly one entry per breach/drift path, and only for those
  const evPaths = r.evidence.map((e) => e.property_path);
  if (!same(evPaths, [...breaches, ...drift])) p.push(`${id}: evidence entries do not correspond one-to-one with breach/drift paths`);
  for (const e of r.evidence) {
    const want = e.evidence_kind === 'EMPTY_ARRAY_CONTAINER' ? 'ALERT_DRIFT' : decide(e.policy_state, 'PRESENT');
    if (e.decision !== want) p.push(`${id}: evidence "${e.property_path}" decision ${e.decision} contradicts policy_state ${e.policy_state}`);
  }

  // 5. the verdict and exit code must follow from the facts above
  const v = deriveVerdict(r);
  if (v !== r.verdict) p.push(`${id}: verdict ${r.verdict} does not follow from the submitted facts (derived ${v})`);
  const x = r.exit_code;
  if (['PASS', 'DRIFT', 'NOT_EVALUATED'].includes(r.verdict) && x !== 0) p.push(`${id}: verdict ${r.verdict} requires exit_code 0`);
  if (['CONFIRMED_BOPLA', 'BFLA_VIOLATION', 'BOLA_VIOLATION', 'STATUS_ASSERTION_FAILED'].includes(r.verdict) && x === 0) p.push(`${id}: verdict ${r.verdict} requires a non-zero exit_code`);
  if (r.verdict === 'OPERATIONAL_ERROR' && x === 0) p.push(`${id}: OPERATIONAL_ERROR requires a non-zero exit_code`);
  return p;
}

export function checkSubmission(sub: RunSubmission, now: number = Date.now()): string[] {
  const p: string[] = [];
  const t0 = Date.parse(sub.run.started_at); const t1 = Date.parse(sub.run.finished_at);
  if (t1 < t0) p.push('run.finished_at is before run.started_at');
  if (t1 > now + SLACK_MS || t0 > now + SLACK_MS) p.push('run timestamps are in the future');
  const ids = new Set<string>();
  for (const r of sub.results) {
    if (r.run_id !== sub.run.run_id) p.push(`${r.execution_id}: run_id ${r.run_id} does not match run.run_id`);
    if (ids.has(r.execution_id)) p.push(`${r.execution_id}: duplicate execution_id in submission`);
    ids.add(r.execution_id);
    const t = Date.parse(r.started_at);
    if (t < t0 - SLACK_MS || t > t1 + SLACK_MS) p.push(`${r.execution_id}: started_at outside the run window`);
    p.push(...checkResult(r));
  }
  return p.slice(0, 50); // bounded so an error response cannot itself be huge
}
