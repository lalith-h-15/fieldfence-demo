import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExecutionResultSchema, RunSubmissionSchema, FindingEvidenceSchema } from '../src';

const fp = { algorithm: 'HMAC-SHA256', key_id: 'abcdef01', digest: 'a'.repeat(64) } as const;
const result = {
  execution_id: 'ex_' + 'a'.repeat(24), execution_key: 'ek_' + 'b'.repeat(16), run_id: 'run_' + 'c'.repeat(16),
  external_ref: null, endpoint_id: 'e1', identity: 's101', method: 'GET', path: '/api/students/101', expected_status: 200,
  started_at: '2026-12-02T00:00:00.000Z', duration_ms: 5,
  http: { status: 200, content_type: 'application/json', body_bytes: 10, body_fingerprint: fp },
  status_result: 'STATUS_MATCH', bola_result: 'BOLA_OWNERSHIP_CONFIRMED',
  bopla: { outcome: 'EVALUATED', breaches: [], drift: [], drift_state: 'NO_DRIFT', observations: [], containers: [] },
  evidence: [], operational_error: null, verdict: 'PASS', exit_code: 0,
};

test('a minimal valid execution result parses', () => assert.ok(ExecutionResultSchema.safeParse(result).success));

test('STRICT: an extra "body" / "response_body" / "headers" field is REJECTED, not silently accepted', () => {
  for (const k of ['body', 'response_body', 'headers', 'authorization', 'token']) {
    assert.equal(ExecutionResultSchema.safeParse({ ...result, [k]: 'x' }).success, false, k);
    assert.equal(ExecutionResultSchema.safeParse({ ...result, http: { ...result.http, [k]: 'x' } }).success, false, `http.${k}`);
  }
});

test('evidence requires a keyed fingerprint and rejects a bare plain-hash shape', () => {
  const ev = { evidence_kind: 'LEAF', property_path: 'risk_flag', policy_state: 'EXPLICITLY_DENIED', decision: 'ALERT_BREACH',
    leaf_kinds: ['VALUE'], occurrences: 1, value_types: ['string'], max_value_length: 19, fingerprint: fp, preview: null };
  assert.ok(FindingEvidenceSchema.safeParse(ev).success);
  assert.equal(FindingEvidenceSchema.safeParse({ ...ev, fingerprint: 'a'.repeat(64) }).success, false);
  assert.equal(FindingEvidenceSchema.safeParse({ ...ev, value: 'HIGH_ATTRITION_RISK' }).success, false);
  assert.equal(FindingEvidenceSchema.safeParse({ ...ev, decision: 'PASS_ALLOWED' }).success, false); // only breaches/drift carry evidence
});

test('exit codes are limited to the frozen set {0,1,3}; ids must match their formats', () => {
  assert.equal(ExecutionResultSchema.safeParse({ ...result, exit_code: 2 }).success, false);
  assert.equal(ExecutionResultSchema.safeParse({ ...result, execution_id: 'ex_short' }).success, false);
  assert.equal(RunSubmissionSchema.safeParse({ schema_version: 1, run: {}, results: [] }).success, false);
});
