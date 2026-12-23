// Regression tests for the FROZEN Revision 2.3.5 extraction contract (rules 1-5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractPropertyPaths, evaluateResponse, UnsupportedStructureError, ShapeMismatchError, MalformedPayloadException,
} from '../src';
import type { ActualResponse, RolePolicy } from '../src';

const json = (body: unknown, status = 200): ActualResponse =>
  ({ status, headers: { 'content-type': 'application/json' }, body });
const paths = (b: unknown) => [...extractPropertyPaths(b).paths].sort();
const decisionOf = (r: ReturnType<typeof evaluateResponse>, p: string) => r.decisions.find((d) => d.property_path === p);

// ---- Rule 1: objects -------------------------------------------------------------------------
test('R1 empty object is a terminal leaf: parent path emitted', () => {
  assert.deepEqual(paths({ audit_metadata: {} }), ['audit_metadata']);
  assert.deepEqual(paths({ profile: { extra: {} } }), ['profile.extra']);
});
test('R1 non-empty object is structural: own path NOT emitted, children inspected', () => {
  assert.deepEqual(paths({ profile: { display_name: 'A', address: { city: 'X' } } }), ['profile.address.city', 'profile.display_name']);
});
test('R1 empty object goes through the normal matcher: denied -> ALERT_BREACH', () => {
  const r = evaluateResponse({ response: json({ audit_metadata: {} }), rolePolicy: { allow: [], deny: ['audit_metadata'] } });
  assert.deepEqual(r.breaches, ['audit_metadata']);
  assert.equal(decisionOf(r, 'audit_metadata')!.decision, 'ALERT_BREACH');
});
test('R1 empty object: allowed -> PASS_ALLOWED; unreviewed -> ALERT_DRIFT', () => {
  const allowed = evaluateResponse({ response: json({ meta: {} }), rolePolicy: { allow: ['meta'] } });
  assert.equal(decisionOf(allowed, 'meta')!.decision, 'PASS_ALLOWED');
  const unrev = evaluateResponse({ response: json({ meta: {} }), rolePolicy: { allow: [], deny: [] } });
  assert.equal(decisionOf(unrev, 'meta')!.decision, 'ALERT_DRIFT');
  assert.equal(unrev.drift_state, 'ALERT_DRIFT');
});
test('R1/R5 non-empty structural container is never policy-evaluated', () => {
  const r = evaluateResponse({ response: json({ profile: { display_name: 'A' } }), rolePolicy: { allow: ['profile.display_name'], deny: ['profile'] } });
  assert.equal(decisionOf(r, 'profile')?.presence, 'ABSENT'); // declared in policy but never observed as a leaf
  assert.deepEqual(r.breaches, []);                           // so deny:["profile"] cannot fire on a container
  assert.equal(r.decisions.filter((d) => d.presence === 'PRESENT').length, 1);
});
test('R1 root-level empty object {} has no parent path: emits nothing, no error', () => {
  assert.deepEqual(paths({}), []);
});

// ---- Rule 2: arrays --------------------------------------------------------------------------
test('R2 empty array emits parent_key[]', () => {
  const e = extractPropertyPaths({ marks: [] });
  assert.deepEqual([...e.emptyArrays.keys()], ['marks[]']);
  assert.deepEqual([...e.paths], []);
});
test('R2 empty array is decided by the frozen container rule (not the matcher)', () => {
  const r = evaluateResponse({ response: json({ marks: [], notes: [] }), rolePolicy: { allow: ['marks[].course'], deny: [] } });
  assert.deepEqual(Object.fromEntries(r.containers.map((c) => [c.container_path, c.result])),
    { 'marks[]': 'EMPTY_ARRAY_PERMITTED', 'notes[]': 'UNREVIEWED_CONTAINER' });
  assert.equal(r.drift_state, 'ALERT_DRIFT');
});
test('R2 array of primitives emits the BARE parent key (no brackets)', () => {
  assert.deepEqual(paths({ admin_notes: ['a', 'b'] }), ['admin_notes']);
  assert.deepEqual(paths({ nums: [1, 2], flags: [true, false] }), ['flags', 'nums']);
});
test('R2 primitive array under a deny rule -> ALERT_BREACH on the bare key', () => {
  const r = evaluateResponse({ response: json({ admin_notes: ['x'] }), rolePolicy: { allow: [], deny: ['admin_notes'] } });
  assert.deepEqual(r.breaches, ['admin_notes']);
});
test('R2 array of objects recurses as parent[].child; no naked container path', () => {
  const p = paths({ marks: [{ course: 'A', score: 1 }, { course: 'B' }] });
  assert.deepEqual(p, ['marks[].course', 'marks[].score']);
  assert.ok(!p.includes('marks') && !p.includes('marks[]'));
});
test('R2 elements are uniform: properties from any element are unioned under []', () => {
  assert.deepEqual(paths({ items: [{ a: 1 }, { b: 2 }, { a: 3, c: 4 }] }), ['items[].a', 'items[].b', 'items[].c']);
});
test('R2 object arrays: deny rule fires on parent[].child', () => {
  const r = evaluateResponse({ response: json({ items: [{ name: 'A', disciplinary_record: 'x' }] }),
    rolePolicy: { allow: ['items[].name'], deny: ['items[].disciplinary_record'] } });
  assert.deepEqual(r.breaches, ['items[].disciplinary_record']);
});
test('R2 arrays inside objects inside arrays are allowed (only array-in-array is unsupported)', () => {
  assert.deepEqual(paths({ a: [{ tags: ['x'] }] }), ['a[].tags']);
});

// ---- Rule 3: null ----------------------------------------------------------------------------
test('R3 null emits its parent path as a terminal leaf', () => {
  assert.deepEqual(paths({ risk_flag: null, profile: { remarks: null } }), ['profile.remarks', 'risk_flag']);
});
test('R3 null goes through the matcher: denied null -> ALERT_BREACH', () => {
  const r = evaluateResponse({ response: json({ risk_flag: null }), rolePolicy: { allow: [], deny: ['risk_flag'] } });
  assert.deepEqual(r.breaches, ['risk_flag']);
});
test('R3 array of only nulls is a primitive array: bare parent path', () => {
  assert.deepEqual(paths({ x: [null, null] }), ['x']);
});

// ---- Rule 4: unsupported structures ----------------------------------------------------------
test('R4 root-level array -> UnsupportedStructureError, never flattened', () => {
  assert.throws(() => extractPropertyPaths([{ a: 1 }]), UnsupportedStructureError);
  const r = evaluateResponse({ response: json([{ risk_flag: 1 }]), rolePolicy: { deny: ['risk_flag'] } });
  assert.equal(r.outcome, 'OPERATIONAL_ERROR');
  assert.equal(r.error_code, 'UNSUPPORTED_STRUCTURE');
  assert.deepEqual(r.breaches, []);
});
test('R4 nested (multidimensional) array -> SHAPE_MISMATCH_ERROR', () => {
  assert.throws(() => extractPropertyPaths({ m: [[1, 2], [3]] }), ShapeMismatchError);
  assert.throws(() => extractPropertyPaths({ a: [{ m: [[1]] }] }), ShapeMismatchError);
  const r = evaluateResponse({ response: json({ m: [[1]] }), rolePolicy: {} });
  assert.equal(r.outcome, 'OPERATIONAL_ERROR');
  assert.equal(r.error_code, 'SHAPE_MISMATCH_ERROR');
});
test('R4 mixed-type arrays -> MalformedPayloadException', () => {
  for (const arr of [[1, 'a'], ['a', { b: 1 }], [{ a: 1 }, 2], [true, 1]]) {
    assert.throws(() => extractPropertyPaths({ x: arr }), MalformedPayloadException);
  }
  const r = evaluateResponse({ response: json({ x: [1, 'a'] }), rolePolicy: {} });
  assert.equal(r.error_code, 'MalformedPayloadException');
});
test('R4 property names containing . [ ] are never interpreted as path syntax -> rejected', () => {
  for (const key of ['a.b', 'items[]', 'x[0]', 'a]b']) {
    assert.throws(() => extractPropertyPaths({ [key]: 1 }), UnsupportedStructureError, key);
    assert.throws(() => extractPropertyPaths({ ok: [{ [key]: 1 }] }), UnsupportedStructureError, key);
  }
  // the classic bypass: key "a.b" must not be confused with {a:{b:..}}
  const r = evaluateResponse({ response: json({ 'profile.internal_remarks': 'leak' }), rolePolicy: { deny: ['profile.internal_remarks'] } });
  assert.equal(r.outcome, 'OPERATIONAL_ERROR');
});
test('R4 operational errors never produce security findings', () => {
  for (const body of [[1], { m: [[1]] }, { x: [1, 'a'] }, { 'a.b': 1 }]) {
    const r = evaluateResponse({ response: json(body), rolePolicy: { allow: ['*'], deny: ['a', 'x', 'm'] } });
    assert.equal(r.outcome, 'OPERATIONAL_ERROR');
    assert.deepEqual([r.breaches, r.drift], [[], []]);
  }
});

// ---- Rule 5: shape manifest & policy evaluation ----------------------------------------------
test('R5 shape-manifest violation -> SHAPE_MISMATCH_ERROR (empty and non-empty arrays)', () => {
  const policy: RolePolicy = { allow: ['items[].id'], deny: [] };
  for (const body of [{ items: [] }, { items: [{ id: 1 }] }]) {
    const r = evaluateResponse({ response: json(body), rolePolicy: policy, shapeManifest: { items: 'TERMINAL_PRIMITIVE' } });
    assert.equal(r.outcome, 'OPERATIONAL_ERROR');
    assert.equal(r.error_code, 'SHAPE_MISMATCH_ERROR');
  }
  const ok = evaluateResponse({ response: json({ items: [{ id: 1 }] }), rolePolicy: policy, shapeManifest: { items: 'OBJECT_ARRAY_CONTAINER' } });
  assert.equal(ok.outcome, 'EVALUATED');
});
test('R5 canonical [] notation is preserved end-to-end', () => {
  const r = evaluateResponse({ response: json({ roster: [{ internal_remarks: 'r' }] }),
    rolePolicy: { allow: ['roster[].internal_remarks'], deny: ['faculty.salary_band'] } });
  assert.equal(decisionOf(r, 'roster[].internal_remarks')!.decision, 'PASS_ALLOWED');
});
test('R5 evaluated set = terminal leaves + empty objects + empty arrays + nulls (all four together)', () => {
  const r = evaluateResponse({
    response: json({ id: 1, nothing: null, meta: {}, marks: [], profile: { display_name: 'A' } }),
    rolePolicy: { allow: ['id', 'nothing', 'meta', 'marks[].course', 'profile.display_name'], deny: [] },
  });
  assert.deepEqual(r.decisions.filter((d) => d.presence === 'PRESENT').map((d) => d.property_path), ['id', 'meta', 'nothing', 'profile.display_name']);
  assert.deepEqual(r.containers.map((c) => c.container_path), ['marks[]']);
  assert.equal(r.drift_state, 'NO_DRIFT');
});
