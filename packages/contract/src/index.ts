// @fieldfence/contract: the agent <-> backend wire format (version 1).
// Every object is .strict(): an unexpected field (for example a stray "body") makes validation FAIL
// instead of being silently uploaded. Minimal-evidence is therefore enforced by the schema itself.
import { z } from 'zod';

export const CONTRACT_VERSION = 1 as const;
export const ENGINE_REVISION = '2.3.5' as const;

const hex = (n: number) => z.string().regex(new RegExp(`^[0-9a-f]{${n}}$`));
const shortText = (max: number) => z.string().min(1).max(max);

// ---- frozen vocabularies (mirrors packages/engine/frozen/validator.js) ---------------------------------
export const PolicyStateSchema = z.enum(['EXPLICITLY_DENIED', 'ALLOWED', 'UNREVIEWED']);
export const PresenceSchema = z.enum(['PRESENT', 'ABSENT']);
export const BoplaDecisionSchema = z.enum([
  'ALERT_BREACH', 'PASS_ABSENT', 'PASS_ALLOWED', 'PASS_ALLOWED_ABSENT', 'ALERT_DRIFT', 'NO_DRIFT_ABSENT',
]);
export const StatusResultSchema = z.enum([
  'STATUS_MATCH', 'STATUS_ASSERTION_FAILED', 'BFLA_VIOLATION', 'BFLA_DENIAL_CONFIRMED', 'HTTP_SERVER_ERROR', 'TRANSPORT_ERROR',
]);
export const BolaResultSchema = z.enum([
  'BOLA_OWNERSHIP_CONFIRMED', 'BOLA_DENIAL_CONFIRMED', 'BOLA_VIOLATION', 'BOLA_ANOMALOUS_OBJECT', 'BOLA_INCONCLUSIVE', 'NOT_APPLICABLE',
]);
export const LeafKindSchema = z.enum(['VALUE', 'NULL', 'EMPTY_OBJECT', 'PRIMITIVE_ARRAY']);
export const ContainerResultSchema = z.enum([
  'EMPTY_ARRAY_PERMITTED', 'EMPTY_ARRAY_CONTAINER', 'UNREVIEWED_CONTAINER', 'NON_EMPTY_ARRAY', 'SHAPE_MISMATCH_ERROR',
]);

// ---- operational errors: NEVER a security verdict, NEVER "clean" ---------------------------------------
export const OperationalErrorCodeSchema = z.enum([
  'TIMEOUT', 'CONNECTION_REFUSED', 'CONNECTION_RESET', 'DNS_FAILURE', 'TLS_FAILURE', 'NETWORK_ERROR',
  'BODY_TOO_LARGE', 'INVALID_JSON', 'AUTH_FAILED', 'HTTP_SERVER_ERROR',
  'UNSUPPORTED_STRUCTURE', 'SHAPE_MISMATCH_ERROR', 'MalformedPayloadException',
]);
export const OperationalErrorSchema = z.object({
  code: OperationalErrorCodeSchema,
  message: shortText(300), // fixed, agent-authored text; never raw library error text or header values
}).strict();

// ---- evidence ----------------------------------------------------------------------------------------
/**
 * HMAC-SHA256 keyed fingerprint. NOT recoverable and NOT a plain hash: without the agent's secret key a
 * low-entropy value such as "HIGH" cannot be brute-forced from it. It only lets two fingerprints made with
 * the same key_id be compared for equality.
 */
export const FingerprintSchema = z.object({
  algorithm: z.literal('HMAC-SHA256'),
  key_id: z.string().regex(/^(ephemeral-)?[0-9a-f]{8}$/),
  digest: hex(64),
}).strict();

export const FindingEvidenceSchema = z.object({
  evidence_kind: z.enum(['LEAF', 'EMPTY_ARRAY_CONTAINER']),
  property_path: shortText(300),
  policy_state: PolicyStateSchema,
  decision: z.enum(['ALERT_BREACH', 'ALERT_DRIFT']),
  leaf_kinds: z.array(LeafKindSchema).max(4),
  occurrences: z.number().int().min(0).max(100000),
  value_types: z.array(z.enum(['string', 'number', 'boolean', 'null', 'object', 'array'])).max(6),
  max_value_length: z.number().int().min(0).max(10_000_000),
  fingerprint: FingerprintSchema, // always present: a keyed, non-reversible fingerprint
  preview: z.string().max(40).nullable(), // null unless the operator explicitly enabled masked previews
}).strict();

export const ObservationSchema = z.object({
  property_path: shortText(300),
  policy_state: PolicyStateSchema,
  presence: PresenceSchema,
  decision: BoplaDecisionSchema,
  leaf_kinds: z.array(LeafKindSchema).max(4),
}).strict();

export const ContainerObservationSchema = z.object({
  container_path: shortText(300),
  result: ContainerResultSchema,
}).strict();

export const BoplaSchema = z.object({
  outcome: z.enum(['EVALUATED', 'NOT_ELIGIBLE', 'NOT_CONFIGURED', 'OPERATIONAL_ERROR', 'NOT_RUN']),
  breaches: z.array(shortText(300)),
  drift: z.array(shortText(300)),
  drift_state: z.enum(['NO_DRIFT', 'ALERT_DRIFT']),
  observations: z.array(ObservationSchema).max(20000),
  containers: z.array(ContainerObservationSchema).max(5000),
}).strict();

export const VerdictSchema = z.enum([
  'CONFIRMED_BOPLA', 'BFLA_VIOLATION', 'BOLA_VIOLATION', 'OPERATIONAL_ERROR', 'STATUS_ASSERTION_FAILED', 'DRIFT', 'NOT_EVALUATED', 'PASS',
]);

export const ExecutionResultSchema = z.object({
  execution_id: z.string().regex(/^ex_[0-9a-f]{24}$/),
  execution_key: z.string().regex(/^ek_[0-9a-f]{16}$/),
  run_id: z.string().regex(/^run_[0-9a-f]{16}$/),
  external_ref: z.string().max(100).nullable(), // e.g. the manifest execution id "O01_v1"
  /** The policy key this check was judged under. Sent ONLY when the endpoint uses a custom `policy_key` (the default is `identity|path`), so the review queue can address the right policy rule. */
  policy_key: shortText(400).nullable().optional(),
  endpoint_id: shortText(100),
  identity: shortText(60),
  method: z.literal('GET'),
  path: z.string().regex(/^\/[^\s]{0,500}$/),
  expected_status: z.number().int().min(100).max(599),
  started_at: z.string().datetime(),
  duration_ms: z.number().int().min(0).max(10 * 60 * 1000),
  http: z.object({
    status: z.number().int().min(100).max(599).nullable(),
    content_type: z.string().max(200).nullable(),
    body_bytes: z.number().int().min(0).nullable(),
    body_fingerprint: FingerprintSchema.nullable(),
  }).strict(),
  status_result: StatusResultSchema,
  bola_result: BolaResultSchema,
  bopla: BoplaSchema,
  evidence: z.array(FindingEvidenceSchema).max(5000),
  operational_error: OperationalErrorSchema.nullable(),
  verdict: VerdictSchema,
  exit_code: z.union([z.literal(0), z.literal(1), z.literal(3)]),
}).strict();

export const RunSchema = z.object({
  run_id: z.string().regex(/^run_[0-9a-f]{16}$/),
  run_label: shortText(80),
  started_at: z.string().datetime(),
  finished_at: z.string().datetime(),
  config_fingerprint: hex(64),
  policy_fingerprint: hex(64),
  engine_revision: z.literal(ENGINE_REVISION),
  engine_fingerprint: hex(64), // sha256 of the pinned frozen-file hash list
  evidence_key_id: z.string().regex(/^(ephemeral-)?[0-9a-f]{8}$/),
  mode: z.enum(['run', 'benchmark']),
  /** Origin (scheme://host:port) of the target API that was exercised. Never contains credentials or a path. */
  target_origin: z.string().regex(/^https?:\/\/[^\s/?#@]{1,200}$/).nullable().optional(),
  /** Build info the target itself publishes (unauthenticated /__meta), e.g. which serializer is live. Informational only. */
  target_meta: z.object({ serializer: z.string().min(1).max(40), added_fields: z.array(z.string().min(1).max(60)).max(20) }).strict().nullable().optional(),
}).strict();

export const RunSubmissionSchema = z.object({
  schema_version: z.literal(CONTRACT_VERSION),
  run: RunSchema,
  results: z.array(ExecutionResultSchema).min(1).max(5000),
}).strict();

export type FindingEvidence = z.infer<typeof FindingEvidenceSchema>;
export type ExecutionResult = z.infer<typeof ExecutionResultSchema>;
export type RunSubmission = z.infer<typeof RunSubmissionSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
export type OperationalErrorCode = z.infer<typeof OperationalErrorCodeSchema>;
export type Fingerprint = z.infer<typeof FingerprintSchema>;

/** The URL path the backend (Milestone 4) must implement. Defined here so both sides share it. */
export const SUBMIT_PATH = '/api/agent/v1/runs' as const;
export const MAX_SUBMISSION_BYTES = 5 * 1024 * 1024;

/**
 * The ONE place a per-execution verdict is derived. Used by the agent when it produces a result and by the backend
 * when it re-derives the verdict from the submitted facts, so a client cannot claim a verdict its own evidence
 * does not support. Priority: a confirmed finding outranks an operational error; neither is ever PASS.
 */
export function deriveVerdict(r: Pick<ExecutionResult, 'status_result' | 'bola_result' | 'operational_error' | 'bopla' | 'http'>): Verdict {
  const s = r.http.status;
  if (r.bopla.breaches.length > 0) return 'CONFIRMED_BOPLA';
  if (r.status_result === 'BFLA_VIOLATION') return 'BFLA_VIOLATION';
  if (r.bola_result === 'BOLA_VIOLATION') return 'BOLA_VIOLATION';
  if (r.operational_error) return 'OPERATIONAL_ERROR';
  if (r.status_result === 'STATUS_ASSERTION_FAILED' || r.status_result === 'HTTP_SERVER_ERROR') return 'STATUS_ASSERTION_FAILED';
  if (r.bopla.drift_state === 'ALERT_DRIFT') return 'DRIFT';
  if ((r.bopla.outcome === 'NOT_ELIGIBLE' || r.bopla.outcome === 'NOT_CONFIGURED') && s !== null && s >= 200 && s < 300) return 'NOT_EVALUATED';
  return 'PASS';
}

// ---- Review decisions -> policy overrides (agent-readable) -------------------------------------------------------
export const POLICY_OVERRIDES_PATH = '/api/agent/v1/policy-overrides' as const;
export const REVIEW_DECISIONS = ['ALLOW', 'BLOCK', 'WAIVE'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];
/** A property path as the engine writes it ("a.b", "items[].x"); deliberately excludes '*' so a review can never create a wildcard rule. */
export const PROPERTY_PATH_RE = /^[A-Za-z0-9_$-]+(\[\])?(\.[A-Za-z0-9_$-]+(\[\])?)*$/;
/** What reviewers decided, expressed as additions to the agent's policy file. WAIVE is deliberately absent: a waiver changes no policy. */
export const PolicyOverridesSchema = z.object({
  revision: z.literal(1),
  generated_at: z.string(),
  decision_count: z.number().int().nonnegative(),
  rules: z.record(z.string().max(400), z.object({
    allow: z.array(z.string().regex(PROPERTY_PATH_RE)).max(2000),
    deny: z.array(z.string().regex(PROPERTY_PATH_RE)).max(2000),
  }).strict()),
}).strict();
export type PolicyOverrides = z.infer<typeof PolicyOverridesSchema>;
export { sensitiveReason } from './sensitive';
