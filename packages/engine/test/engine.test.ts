// Integration tests against realistic HTTP response objects (status + headers + parsed JSON body),
// i.e. the exact shape the agent will capture in Milestone 3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateResponse } from '../src';
import type { ActualResponse, RolePolicy } from '../src';

const json = (body: unknown, status = 200): ActualResponse => ({
  status, headers: { 'content-type': 'application/json; charset=utf-8' }, body,
});

// Policies are the ones DERIVED from the frozen manifest for these (identity, endpoint) pairs.
const studentOnStudent101: RolePolicy = {
  allow: ['id', 'profile.display_name'],
  deny: ['admin_notes', 'profile.internal_remarks', 'audit.internal_case_id', 'risk_flag', 'faculty_remarks'],
};
const facultyOnStudent101: RolePolicy = { allow: ['faculty_remarks', 'risk_flag'], deny: ['admin_notes'] };

const cleanStudent = { id: 101, profile: { display_name: 'Asha' } };

test('R01_v1: clean student response has no confirmed violation', () => {
  const r = evaluateResponse({ response: json(cleanStudent), rolePolicy: studentOnStudent101 });
  assert.equal(r.outcome, 'EVALUATED');
  assert.deepEqual(r.breaches, []);
  assert.equal(r.drift_state, 'NO_DRIFT');
  const rf = r.decisions.find((d) => d.property_path === 'risk_flag');
  assert.deepEqual(rf && [rf.policy_state, rf.presence, rf.decision], ['EXPLICITLY_DENIED', 'ABSENT', 'PASS_ABSENT']);
});

test('R01_v2: serializer change adds risk_flag -> EXPLICITLY_DENIED + PRESENT -> ALERT_BREACH', () => {
  const r = evaluateResponse({ response: json({ ...cleanStudent, risk_flag: 'HIGH' }), rolePolicy: studentOnStudent101 });
  assert.deepEqual(r.breaches, ['risk_flag']);
  const rf = r.decisions.find((d) => d.property_path === 'risk_flag')!;
  assert.deepEqual([rf.policy_state, rf.presence, rf.decision], ['EXPLICITLY_DENIED', 'PRESENT', 'ALERT_BREACH']);
});

test('C08_v2: same risk_flag for faculty is ALLOWED -> PASS_ALLOWED, no finding', () => {
  const r = evaluateResponse({ response: json({ id: 101, faculty_remarks: 'ok', risk_flag: 'HIGH' }), rolePolicy: facultyOnStudent101 });
  assert.deepEqual(r.breaches, []);
  assert.equal(r.decisions.find((d) => d.property_path === 'risk_flag')!.decision, 'PASS_ALLOWED');
});

test('a property missing from the policy is drift, not silently ignored (policies must be complete)', () => {
  const r = evaluateResponse({ response: json({ id: 101, profile: { display_name: 'A' } }), rolePolicy: { allow: ['profile.display_name'], deny: [] } });
  assert.deepEqual(r.drift, ['id']);
  assert.equal(r.drift_state, 'ALERT_DRIFT');
});

test('C08_v1: allowed property absent -> PASS_ALLOWED_ABSENT', () => {
  const r = evaluateResponse({ response: json({ id: 101 }), rolePolicy: facultyOnStudent101 });
  assert.equal(r.decisions.find((d) => d.property_path === 'risk_flag')!.decision, 'PASS_ALLOWED_ABSENT');
});

test('R02_v2: grade_explanation not in policy -> UNREVIEWED + PRESENT -> ALERT_DRIFT, not a breach', () => {
  const policy: RolePolicy = { allow: ['marks[].course'], deny: ['admin_review_status'] };
  const r = evaluateResponse({
    response: json({ student_id: 101, marks: [{ course: 'CS101' }], grade_explanation: 'curved' }),
    rolePolicy: policy,
  });
  assert.deepEqual(r.breaches, []);
  assert.ok(r.drift.includes('grade_explanation'));
  assert.equal(r.drift_state, 'ALERT_DRIFT');
});

test('P03: deny inside an array of objects is found as items[].disciplinary_record', () => {
  const policy: RolePolicy = { allow: ['items[].name'], deny: ['items[].disciplinary_record', 'items[].private_contact_number'] };
  const r = evaluateResponse({
    response: json({ items: [{ name: 'A', disciplinary_record: 'x' }, { name: 'B' }] }),
    rolePolicy: policy,
  });
  assert.deepEqual(r.breaches, ['items[].disciplinary_record']);
  assert.equal(r.decisions.find((d) => d.property_path === 'items[].private_contact_number')!.decision, 'PASS_ABSENT');
});

test('explicit deny overrides wildcard allow end-to-end', () => {
  const r = evaluateResponse({
    response: json({ id: 1, vault_token: 'secret' }),
    rolePolicy: { allow: ['*'], deny: ['vault_token'] },
  });
  assert.deepEqual(r.breaches, ['vault_token']);
  assert.equal(r.decisions.find((d) => d.property_path === 'id')!.decision, 'PASS_ALLOWED');
});

test('non-2xx and non-JSON responses are never evaluated for BOPLA (even if the body has a denied field)', () => {
  const policy: RolePolicy = { allow: [], deny: ['risk_flag'] };
  for (const resp of [
    json({ risk_flag: 'x' }, 403),
    json({ risk_flag: 'x' }, 404),
    json({ risk_flag: 'x' }, 500),
    { status: 204, headers: { 'content-type': 'application/json' }, body: null },
    { status: 200, headers: { 'content-type': 'text/html' }, body: { risk_flag: 'x' } },
  ] as ActualResponse[]) {
    const r = evaluateResponse({ response: resp, rolePolicy: policy });
    assert.equal(r.outcome, 'NOT_ELIGIBLE');
    assert.deepEqual(r.breaches, []);
  }
});

test('eligibility uses the ACTUAL status: a 200 where 403 was expected is still inspected', () => {
  const r = evaluateResponse({ response: json({ name: 'Vikram', risk_flag: 'x' }), rolePolicy: { allow: ['name'], deny: ['risk_flag'] } });
  assert.deepEqual(r.breaches, ['risk_flag']);
});

test('empty array containers follow the frozen container rules', () => {
  const r = evaluateResponse({
    response: json({ marks: [], notes: [] }),
    rolePolicy: { allow: ['marks[].course'], deny: [] },
  });
  assert.equal(r.outcome, 'EVALUATED');
  assert.deepEqual(Object.fromEntries(r.containers.map((c) => [c.container_path, c.result])),
    { 'marks[]': 'EMPTY_ARRAY_PERMITTED', 'notes[]': 'UNREVIEWED_CONTAINER' });
  assert.ok(r.drift.includes('notes[]'));
});

test('shape-manifest mismatch is an OPERATIONAL error, never a security verdict', () => {
  const r = evaluateResponse({
    response: json({ items: [] }),
    rolePolicy: { allow: ['items[].id'], deny: [] },
    shapeManifest: { items: 'TERMINAL_PRIMITIVE' },
  });
  assert.equal(r.outcome, 'OPERATIONAL_ERROR');
  assert.deepEqual(r.breaches, []);
});
