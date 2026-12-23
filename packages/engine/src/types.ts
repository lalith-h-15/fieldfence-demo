// Shared types for the engine. These mirror the frozen Revision 2.3.5 enums exactly.

export type PolicyState = 'EXPLICITLY_DENIED' | 'ALLOWED' | 'UNREVIEWED';
export type Presence = 'PRESENT' | 'ABSENT';

/** The six BOPLA decisions defined in frozen validator.js (VALID_BOPLA_DECISIONS). */
export type BoplaDecision =
  | 'ALERT_BREACH'
  | 'PASS_ABSENT'
  | 'PASS_ALLOWED'
  | 'PASS_ALLOWED_ABSENT'
  | 'ALERT_DRIFT'
  | 'NO_DRIFT_ABSENT';

export interface RolePolicy {
  allow?: string[];
  deny?: string[];
}

/** What the agent captures from one real HTTP call. */
export interface ActualResponse {
  status: number;
  headers?: Record<string, string>; // lower-case header names
  body?: unknown;
  transportError?: boolean;
  code?: string;
}

/** Structural origin of an emitted leaf path. Lets "items[]" as empty-object leaf be told apart from "items[]" as empty-array container. */
export type LeafKind = 'VALUE' | 'NULL' | 'EMPTY_OBJECT' | 'PRIMITIVE_ARRAY';

export interface PropertyDecision {
  property_path: string;
  /** Why this path is a leaf (empty for ABSENT rows). Leaves go through the ordinary matcher. */
  leaf_kinds: LeafKind[];
  policy_state: PolicyState;
  presence: Presence;
  decision: BoplaDecision;
}

export type ContainerResult =
  | 'EMPTY_ARRAY_PERMITTED'
  | 'EMPTY_ARRAY_CONTAINER'
  | 'UNREVIEWED_CONTAINER'
  | 'NON_EMPTY_ARRAY'
  | 'SHAPE_MISMATCH_ERROR';

export interface ContainerDecision {
  container_path: string; // e.g. "marks[]"
  result: ContainerResult;
}

export type EvaluationOutcome =
  | 'NOT_ELIGIBLE' // not a 2xx JSON object/array: BOPLA not evaluated (frozen rule)
  | 'EVALUATED'
  | 'OPERATIONAL_ERROR'; // e.g. unsupported body shape; never a security verdict

export interface EvaluationResult {
  outcome: EvaluationOutcome;
  /** Present only when outcome !== 'EVALUATED'. */
  reason?: string;
  /** Present when outcome === 'OPERATIONAL_ERROR': SHAPE_MISMATCH_ERROR | UNSUPPORTED_STRUCTURE | MalformedPayloadException. */
  error_code?: string;
  decisions: PropertyDecision[];
  containers: ContainerDecision[];
  /** Properties with decision ALERT_BREACH (confirmed BOPLA). */
  breaches: string[];
  /** Properties with ALERT_DRIFT plus UNREVIEWED_CONTAINER containers. */
  drift: string[];
  /** Same vocabulary as the manifest field expected_drift. */
  drift_state: 'NO_DRIFT' | 'ALERT_DRIFT';
}
