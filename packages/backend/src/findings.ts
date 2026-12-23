// Turns a validated execution result into persisted finding records. Deterministic, no randomness, no LLM.
// Classification truth table (also in docs/CLASSIFICATION.md):
//   EXPLICITLY_DENIED + PRESENT in an actual 2xx JSON response  -> CONFIRMED_BOPLA        SECURITY  HIGH
//   UNREVIEWED        + PRESENT                                 -> UNREVIEWED_DRIFT       DRIFT     REVIEW   (NOT a vulnerability)
//   UNREVIEWED empty-array container                            -> UNREVIEWED_DRIFT       DRIFT     REVIEW
//   status_result BFLA_VIOLATION                                -> BFLA_VIOLATION         SECURITY  CRITICAL
//   bola_result  BOLA_VIOLATION                                 -> BOLA_VIOLATION         SECURITY  HIGH     (benchmark-derived MVP rule)
//   STATUS_ASSERTION_FAILED / 5xx status check failed           -> STATUS_ASSERTION_FAILED CHECK_FAILURE MEDIUM (never BOPLA)
//   operational_error                                           -> OPERATIONAL_ERROR      OPERATIONAL INFO   (never a security finding)
import { createHash } from 'node:crypto';
import type { ExecutionResult, FindingEvidence } from '@fieldfence/contract';

export type FindingClass = 'CONFIRMED_BOPLA' | 'UNREVIEWED_DRIFT' | 'BFLA_VIOLATION' | 'BOLA_VIOLATION' | 'STATUS_ASSERTION_FAILED' | 'OPERATIONAL_ERROR';
export type Category = 'SECURITY' | 'DRIFT' | 'CHECK_FAILURE' | 'OPERATIONAL';
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'REVIEW' | 'INFO';

export interface DerivedFinding {
  finding_key: string; class: FindingClass; category: Category; severity: Severity;
  identity: string; endpoint_id: string; path: string; property_path: string;
  policy_state: string | null; presence: string | null; explanation: string; evidence: FindingEvidence | null;
}

export const CLASS_META: Record<FindingClass, { category: Category; severity: Severity }> = {
  CONFIRMED_BOPLA: { category: 'SECURITY', severity: 'HIGH' },
  BFLA_VIOLATION: { category: 'SECURITY', severity: 'CRITICAL' },
  BOLA_VIOLATION: { category: 'SECURITY', severity: 'HIGH' },
  UNREVIEWED_DRIFT: { category: 'DRIFT', severity: 'REVIEW' },
  STATUS_ASSERTION_FAILED: { category: 'CHECK_FAILURE', severity: 'MEDIUM' },
  OPERATIONAL_ERROR: { category: 'OPERATIONAL', severity: 'INFO' },
};

const key = (agentId: string, r: ExecutionResult, cls: string, prop: string) =>
  createHash('sha256').update(JSON.stringify([agentId, r.identity, r.endpoint_id, r.path, cls, prop])).digest('hex').slice(0, 24);

export function deriveFindings(agentId: string, r: ExecutionResult): DerivedFinding[] {
  const out: DerivedFinding[] = [];
  const add = (cls: FindingClass, prop: string, policy: string | null, presence: string | null, explanation: string, evidence: FindingEvidence | null) =>
    out.push({ finding_key: key(agentId, r, cls, prop), class: cls, ...CLASS_META[cls], identity: r.identity, endpoint_id: r.endpoint_id, path: r.path, property_path: prop, policy_state: policy, presence, explanation, evidence });
  const ev = new Map(r.evidence.map((e) => [e.property_path, e]));
  const where = `identity "${r.identity}" on GET ${r.path}`;

  for (const o of r.bopla.observations) {
    if (o.decision === 'ALERT_BREACH') {
      add('CONFIRMED_BOPLA', o.property_path, o.policy_state, o.presence,
        `Property "${o.property_path}" is EXPLICITLY_DENIED for ${where} and was PRESENT in the actual HTTP ${r.http.status} JSON response. Frozen rule: EXPLICITLY_DENIED + PRESENT = confirmed breach.`, ev.get(o.property_path) ?? null);
    } else if (o.decision === 'ALERT_DRIFT') {
      add('UNREVIEWED_DRIFT', o.property_path, o.policy_state, o.presence,
        `Property "${o.property_path}" is not covered by the policy for ${where} but was PRESENT in the response. Frozen rule: UNREVIEWED + PRESENT = response drift. This is a review item, not a confirmed vulnerability: add the property to the allow or deny list.`, ev.get(o.property_path) ?? null);
    }
  }
  for (const c of r.bopla.containers) {
    if (c.result === 'UNREVIEWED_CONTAINER') {
      add('UNREVIEWED_DRIFT', c.container_path, 'UNREVIEWED', 'PRESENT',
        `Empty array container "${c.container_path}" is not covered by the policy for ${where}. Frozen container rule: UNREVIEWED_CONTAINER = response drift (a review item, not a vulnerability).`, ev.get(c.container_path) ?? null);
    }
  }
  if (r.status_result === 'BFLA_VIOLATION') {
    add('BFLA_VIOLATION', '', null, null, `${where} was expected to be denied (function-level authorization) but the actual response was HTTP ${r.http.status}. Frozen BFLA rule: an expected denial answered with success is a violation.`, null);
  }
  if (r.bola_result === 'BOLA_VIOLATION') {
    add('BOLA_VIOLATION', '', null, null, `${where} targeted an object the identity does not own and received HTTP ${r.http.status} instead of a denial. This is a benchmark-derived MVP classification (own vs. foreign object declared in the agent config), not a universal BOLA detector.`, null);
  }
  if (r.status_result === 'STATUS_ASSERTION_FAILED') {
    add('STATUS_ASSERTION_FAILED', '', null, null, `${where} returned HTTP ${r.http.status} but ${r.expected_status} was expected. This is a failed configured check, not a BOPLA finding.`, null);
  }
  if (r.operational_error) {
    add('OPERATIONAL_ERROR', '', null, null, `${where} could not be completed (${r.operational_error.code}). No security conclusion was drawn from this check; it is neither clean nor a finding.`, null);
  }
  return out;
}
