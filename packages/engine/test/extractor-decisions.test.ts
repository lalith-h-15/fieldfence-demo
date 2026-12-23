// Regression tests for the six owner decisions that resolved the extractor's judgment calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractPropertyPaths, evaluateResponse, ShapeMismatchError, MalformedPayloadException, UnsupportedStructureError,
} from '../src';
import type { ActualResponse, RolePolicy } from '../src';

const json = (body: unknown): ActualResponse => ({ status: 200, headers: { 'content-type': 'application/json' }, body });
const ev = (body: unknown, rolePolicy: RolePolicy, shapeManifest?: Record<string, string>) =>
  evaluateResponse({ response: json(body), rolePolicy, shapeManifest });
const leaf = (r: ReturnType<typeof ev>, p: string) => r.decisions.find((d) => d.property_path === p && d.presence === 'PRESENT');

// ---- Decision 1: empty arrays route ONLY through evaluateArrayContainer ------------------------
test('D1 empty array: allow-only children -> EMPTY_ARRAY_PERMITTED, and no matcher decision for marks[]', () => {
  const r = ev({ marks: [] }, { allow: ['marks[].course'], deny: [] });
  assert.deepEqual(r.containers, [{ container_path: 'marks[]', result: 'EMPTY_ARRAY_PERMITTED' }]);
  assert.equal(leaf(r, 'marks[]'), undefined);
  assert.equal(r.drift_state, 'NO_DRIFT');
});
test('D1 empty array: deny-only and mixed children -> EMPTY_ARRAY_CONTAINER, zero breach', () => {
  for (const policy of [{ allow: [], deny: ['marks[].score'] }, { allow: ['marks[].course'], deny: ['marks[].score'] }]) {
    const r = ev({ marks: [] }, policy);
    assert.equal(r.containers[0]!.result, 'EMPTY_ARRAY_CONTAINER');
    assert.deepEqual(r.breaches, []);
    assert.equal(r.drift_state, 'NO_DRIFT');
  }
});
test('D1 empty array: no child policy -> UNREVIEWED_CONTAINER (drift), even if policy lists the bare "marks[]" string', () => {
  const r = ev({ marks: [] }, { allow: ['marks[]'], deny: [] });
  assert.equal(r.containers[0]!.result, 'UNREVIEWED_CONTAINER'); // the matcher is NOT consulted for the container
  assert.equal(r.drift_state, 'ALERT_DRIFT');
  assert.deepEqual(r.breaches, []);
});
test('D1 empty array: shape contradiction -> SHAPE_MISMATCH_ERROR', () => {
  const r = ev({ marks: [] }, { allow: ['marks[].course'] }, { marks: 'TERMINAL_PRIMITIVE' });
  assert.equal(r.outcome, 'OPERATIONAL_ERROR');
  assert.equal(r.error_code, 'SHAPE_MISMATCH_ERROR');
});

// ---- Decision 2: every array validated against the shape manifest ------------------------------
test('D2 shape manifest is enforced for non-empty arrays and for arrays nested in objects/arrays', () => {
  const policy: RolePolicy = { allow: ['*'], deny: [] };
  const bad = [
    [{ items: [{ id: 1 }] }, { items: 'TERMINAL_PRIMITIVE' }],
    [{ p: { tags: ['a'] } }, { 'p.tags': 'SOMETHING_ELSE' }],
    [{ a: [{ tags: ['x'] }] }, { 'a[].tags': 'NOPE' }],
  ] as const;
  for (const [body, shape] of bad) {
    const r = ev(body, policy, { ...shape });
    assert.equal(r.error_code, 'SHAPE_MISMATCH_ERROR', JSON.stringify(body));
    assert.deepEqual([r.breaches, r.drift], [[], []]);
  }
  assert.equal(ev({ items: [{ id: 1 }] }, policy, { items: 'OBJECT_ARRAY_CONTAINER' }).outcome, 'EVALUATED');
  assert.equal(ev({ tags: ['a'] }, policy, { tags: 'TERMINAL_PRIMITIVE_ARRAY' }).outcome, 'EVALUATED');
});

// ---- Decision 3: heterogeneity by JSON type ----------------------------------------------------
test('D3 [1, null] is heterogeneous -> MalformedPayloadException; [null, null] is a primitive array', () => {
  assert.throws(() => extractPropertyPaths({ x: [1, null] }), MalformedPayloadException);
  assert.throws(() => extractPropertyPaths({ x: [null, 'a'] }), MalformedPayloadException);
  assert.throws(() => extractPropertyPaths({ x: [{}, null] }), MalformedPayloadException);
  const e = extractPropertyPaths({ x: [null, null] });
  assert.deepEqual([...e.paths], ['x']);
  assert.deepEqual([...e.leafKinds.get('x')!], ['PRIMITIVE_ARRAY']);
  assert.equal(ev({ x: [1, null] }, {}).error_code, 'MalformedPayloadException');
});
test('D3 homogeneous arrays of one JSON type are accepted (string/number/boolean/object)', () => {
  for (const arr of [['a', 'b'], [1, 2.5], [true, false], [{ a: 1 }, { b: 2 }], [{}, { a: 1 }]]) {
    assert.doesNotThrow(() => extractPropertyPaths({ x: arr }));
  }
});

// ---- Decision 4: nested-array detection precedes heterogeneity ---------------------------------
test('D4 an array both nested and heterogeneous -> SHAPE_MISMATCH_ERROR (not MalformedPayloadException)', () => {
  for (const arr of [[[1], 'a'], ['a', [1]], [[1], { a: 1 }], [1, [2], null]]) {
    assert.throws(() => extractPropertyPaths({ x: arr }), ShapeMismatchError, JSON.stringify(arr));
    assert.equal(ev({ x: arr }, {}).error_code, 'SHAPE_MISMATCH_ERROR');
  }
});

// ---- Decision 5: UNSUPPORTED_STRUCTURE and SHAPE_MISMATCH_ERROR codes --------------------------
test('D5 root array and reserved property names -> UNSUPPORTED_STRUCTURE operational error, no findings', () => {
  const cases: unknown[] = [[{ risk_flag: 1 }], { 'a.b': 1 }, { 'a[0]': 1 }, { ok: [{ 'x]': 1 }] }];
  for (const body of cases) {
    assert.throws(() => extractPropertyPaths(body), UnsupportedStructureError);
    const r = ev(body, { allow: ['*'], deny: ['risk_flag'] });
    assert.equal(r.outcome, 'OPERATIONAL_ERROR');
    assert.equal(r.error_code, 'UNSUPPORTED_STRUCTURE');
    assert.deepEqual([r.breaches, r.drift, r.decisions], [[], [], []]);
  }
});
test('D5 nested arrays and shape contradictions keep SHAPE_MISMATCH_ERROR (distinct from UNSUPPORTED_STRUCTURE)', () => {
  assert.equal(ev({ m: [[1]] }, {}).error_code, 'SHAPE_MISMATCH_ERROR');
  assert.equal(ev({ m: [1] }, {}, { m: 'BAD' }).error_code, 'SHAPE_MISMATCH_ERROR');
});

// ---- Decision 6: {"items":[{}]} (empty-object leaf) vs {"items":[]} (empty-array container) -----
test('D6 extractor output keeps the two cases structurally distinct despite the same text path "items[]"', () => {
  const leafCase = extractPropertyPaths({ items: [{}] });
  assert.deepEqual([...leafCase.paths], ['items[]']);
  assert.deepEqual([...leafCase.leafKinds.get('items[]')!], ['EMPTY_OBJECT']);
  assert.equal(leafCase.emptyArrays.size, 0);

  const containerCase = extractPropertyPaths({ items: [] });
  assert.deepEqual([...containerCase.paths], []);
  assert.deepEqual([...containerCase.emptyArrays.keys()], ['items[]']);
  assert.equal(containerCase.leafKinds.size, 0);
});
test('D6 {"items":[{}]} ALLOWED -> PASS_ALLOWED via ordinary matcher; no container decision', () => {
  const r = ev({ items: [{}] }, { allow: ['items[]'], deny: [] });
  const d = leaf(r, 'items[]')!;
  assert.deepEqual([d.policy_state, d.decision, d.leaf_kinds], ['ALLOWED', 'PASS_ALLOWED', ['EMPTY_OBJECT']]);
  assert.deepEqual(r.containers, []);
  assert.deepEqual([r.breaches, r.drift_state], [[], 'NO_DRIFT']);
});
test('D6 {"items":[{}]} EXPLICITLY_DENIED -> ALERT_BREACH via ordinary matcher', () => {
  const r = ev({ items: [{}] }, { allow: [], deny: ['items[]'] });
  const d = leaf(r, 'items[]')!;
  assert.deepEqual([d.policy_state, d.decision], ['EXPLICITLY_DENIED', 'ALERT_BREACH']);
  assert.deepEqual(r.breaches, ['items[]']);
  assert.deepEqual(r.containers, []);
});
test('D6 {"items":[{}]} UNREVIEWED -> ALERT_DRIFT via ordinary matcher', () => {
  const r = ev({ items: [{}] }, { allow: ['id'], deny: [] });
  const d = leaf(r, 'items[]')!;
  assert.deepEqual([d.policy_state, d.decision], ['UNREVIEWED', 'ALERT_DRIFT']);
  assert.deepEqual([r.breaches, r.drift, r.drift_state], [[], ['items[]'], 'ALERT_DRIFT']);
  assert.deepEqual(r.containers, []);
});
test('D6 mirror: {"items":[]} with the SAME policies never reaches the matcher', () => {
  const allowed = ev({ items: [] }, { allow: ['items[]'], deny: [] });
  const denied = ev({ items: [] }, { allow: [], deny: ['items[]'] });
  for (const r of [allowed, denied]) {
    assert.equal(leaf(r, 'items[]'), undefined);          // no PRESENT leaf decision
    assert.deepEqual(r.breaches, []);                      // so deny on "items[]" cannot breach a container
    assert.deepEqual(r.containers, [{ container_path: 'items[]', result: 'UNREVIEWED_CONTAINER' }]);
  }
});
test('D6 both kinds in ONE response at the same path are kept separate (regression: path-keyed overwrite bug)', () => {
  const r = ev({ a: [{ items: [] }, { items: [{}] }] }, { allow: ['a[].items[].x'], deny: [] });
  assert.deepEqual(r.containers, [{ container_path: 'a[].items[]', result: 'EMPTY_ARRAY_PERMITTED' }]);
  const d = leaf(r, 'a[].items[]')!;
  assert.deepEqual([d.leaf_kinds, d.decision], [['EMPTY_OBJECT'], 'ALERT_DRIFT']);
});
test('D6 empty-object elements across several array items collapse to one leaf', () => {
  assert.deepEqual([...extractPropertyPaths({ items: [{}, {}, {}] }).paths], ['items[]']);
});
