// evaluate.ts: applies the frozen rules to one captured response. Pure function: no I/O, no clock.
import {
  matchPolicyState, isBoplaEligible, evaluateArrayContainer,
} from './frozen';
import { extractPropertyPaths, ExtractionError } from './extract';
import type {
  ActualResponse, BoplaDecision, EvaluationResult, PolicyState, Presence, PropertyDecision,
  RolePolicy, ContainerDecision,
} from './types';

/**
 * The six-way decision table. It is the same table frozen validator.js enforces on the manifest;
 * test/manifest-driven.test.ts proves they agree on every record.
 */
export function decide(state: PolicyState, presence: Presence): BoplaDecision {
  if (state === 'EXPLICITLY_DENIED') return presence === 'PRESENT' ? 'ALERT_BREACH' : 'PASS_ABSENT';
  if (state === 'ALLOWED') return presence === 'PRESENT' ? 'PASS_ALLOWED' : 'PASS_ALLOWED_ABSENT';
  return presence === 'PRESENT' ? 'ALERT_DRIFT' : 'NO_DRIFT_ABSENT';
}

export interface EvaluateInput {
  response: ActualResponse;
  rolePolicy: RolePolicy;
  /**
   * Optional closed universe of paths to also report when ABSENT (needed for PASS_ABSENT /
   * NO_DRIFT_ABSENT rows). The policy's own explicit allow/deny paths are always included.
   */
  universe?: string[];
  /** Optional shape manifest forwarded to the frozen evaluateArrayContainer. */
  shapeManifest?: Record<string, string>;
}

const empty = (): Pick<EvaluationResult, 'decisions' | 'containers' | 'breaches' | 'drift' | 'drift_state'> => ({
  decisions: [], containers: [], breaches: [], drift: [], drift_state: 'NO_DRIFT',
});

export function evaluateResponse(input: EvaluateInput): EvaluationResult {
  const { response, rolePolicy } = input;

  // Frozen rule: actual HTTP status + JSON content-type decide eligibility, not the expected status.
  if (!isBoplaEligible(response)) {
    return { outcome: 'NOT_ELIGIBLE', reason: `status=${response?.status} not an eligible 2xx JSON object/array`, ...empty() };
  }

  let extraction;
  try {
    extraction = extractPropertyPaths(response.body);
  } catch (err) {
    if (err instanceof ExtractionError) {
      return { outcome: 'OPERATIONAL_ERROR', error_code: err.code, reason: err.message, ...empty() };
    }
    throw err;
  }

  const observed = extraction.paths;
  const declared = new Set<string>([
    ...(rolePolicy.allow ?? []).filter((p) => p !== '*'),
    ...(rolePolicy.deny ?? []),
    ...(input.universe ?? []),
  ]);

  const decisions: PropertyDecision[] = [];
  for (const path of observed) {
    const state = matchPolicyState(path, rolePolicy);
    decisions.push({ property_path: path, leaf_kinds: [...(extraction.leafKinds.get(path) ?? [])], policy_state: state, presence: 'PRESENT', decision: decide(state, 'PRESENT') });
  }
  for (const path of declared) {
    if (observed.has(path)) continue;
    const state = matchPolicyState(path, rolePolicy);
    decisions.push({ property_path: path, leaf_kinds: [], policy_state: state, presence: 'ABSENT', decision: decide(state, 'ABSENT') });
  }
  decisions.sort((a, b) => a.property_path.localeCompare(b.property_path));

  // Shape-manifest check uses the frozen evaluateArrayContainer for EVERY array seen. Empty arrays are
  // additionally decided by it (EMPTY_ARRAY_PERMITTED / EMPTY_ARRAY_CONTAINER / UNREVIEWED_CONTAINER).
  const containers: ContainerDecision[] = [];
  let shapeMismatch: string | null = null;
  for (const { key: arrayKey, value } of extraction.arrays) {
    const result = evaluateArrayContainer(arrayKey, value, rolePolicy, input.shapeManifest ?? {});
    if (result === 'SHAPE_MISMATCH_ERROR') { shapeMismatch = arrayKey; continue; }
    if (value.length === 0) containers.push({ container_path: `${arrayKey}[]`, result }); // container observation only
  }
  containers.sort((a, b) => a.container_path.localeCompare(b.container_path));

  if (shapeMismatch !== null) {
    return {
      outcome: 'OPERATIONAL_ERROR', error_code: 'SHAPE_MISMATCH_ERROR',
      reason: `SHAPE_MISMATCH_ERROR: array "${shapeMismatch}" violates shape manifest`,
      decisions: [], containers: [], breaches: [], drift: [], drift_state: 'NO_DRIFT',
    };
  }

  const breaches = decisions.filter((d) => d.decision === 'ALERT_BREACH').map((d) => d.property_path);
  const drift = [
    ...decisions.filter((d) => d.decision === 'ALERT_DRIFT').map((d) => d.property_path),
    ...containers.filter((c) => c.result === 'UNREVIEWED_CONTAINER').map((c) => c.container_path),
  ];

  return {
    outcome: 'EVALUATED',
    decisions, containers, breaches, drift,
    drift_state: drift.length > 0 ? 'ALERT_DRIFT' : 'NO_DRIFT',
  };
}
