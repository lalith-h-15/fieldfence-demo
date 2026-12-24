import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateResponse } from '@fieldfence/engine';
import type { RolePolicy } from '@fieldfence/engine';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VARIANTS, get, start } from './helpers';
import type { Running } from './helpers';

const policy = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'demo', 'policy.json'), 'utf-8')).rules as Record<string, RolePolicy>;
let v1: Running; let v2: Running;
before(async () => { v1 = await start(VARIANTS.v1, false); v2 = await start(VARIANTS.v2, false); });
after(async () => { await v1.close(); await v2.close(); });

const ev = (g: { status: number; headers: Record<string, string>; body: unknown }, key: string) =>
  evaluateResponse({ response: g, rolePolicy: policy[key]! });

test('authentication: missing, malformed, and wrong tokens are 401; /__meta is public', async () => {
  assert.equal((await get(v1, '/api/students/101')).status, 401);
  assert.equal((await get(v1, '/api/students/101', undefined, 'Bearer short')).status, 401);
  assert.equal((await get(v1, '/api/students/101', undefined, 'Bearer ' + 'x'.repeat(32))).status, 401);
  assert.equal((await get(v1, '/api/students/101', undefined, 'Basic abc')).status, 401);
  const meta = await get(v1, '/__meta');
  assert.equal(meta.status, 200);
  assert.deepEqual((meta.body as { mode: string }).mode, 'demo');
});

test('all four identities authenticate and get 200 on their own resources', async () => {
  assert.equal((await get(v1, '/api/students/101', 's101')).status, 200);
  assert.equal((await get(v1, '/api/faculty/classes/201', 'faculty_a')).status, 200);
  assert.equal((await get(v1, '/api/faculty/classes/202', 'faculty_b')).status, 200);
  assert.equal((await get(v1, '/api/admin/students/101', 'admin1')).status, 200);
});

test('a token only works for its own identity (s101 token cannot read faculty class)', async () => {
  assert.equal((await get(v1, '/api/faculty/classes/201', 's101')).status, 403);
});

test('only GET is accepted; other methods are 405 even without a token', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const r = await fetch(v1.base + '/api/students/101', { method, headers: { authorization: `Bearer ${v1.tokens.admin1}` } });
    assert.equal(r.status, 405, method);
  }
});

test('DEMO mode authorization is correct: BOLA and BFLA attempts are denied (403)', async () => {
  assert.equal((await get(v1, '/api/students/102', 's101')).status, 403);        // O01 closed
  assert.equal((await get(v1, '/api/students/102/marks', 's101')).status, 403);
  assert.equal((await get(v1, '/api/faculty/classes/202', 'faculty_a')).status, 403); // O02 closed
  assert.equal((await get(v1, '/api/admin/students/101', 'faculty_a')).status, 403);  // F01 closed
  assert.equal((await get(v1, '/api/admin/students/101', 's101')).status, 403);
  assert.equal((await get(v1, '/api/students/101', 'faculty_b')).status, 403);
});

test('responses are real JSON over HTTP with a JSON content-type', async () => {
  const g = await get(v1, '/api/students/101', 's101');
  assert.match(g.headers['content-type']!, /^application\/json/);
  assert.deepEqual(g.body, { id: 101, name: 'Student 101', email: 'student101@demo.local', profile: { display_name: 'S101' } });
});

test('CLEAN v1: student response has NO breach and NO drift (reproducible, byte-stable)', async () => {
  const a = await get(v1, '/api/students/101', 's101');
  const b = await get(v1, '/api/students/101', 's101');
  assert.deepEqual(a.body, b.body);
  const r = ev(a, 's101|/api/students/101');
  assert.deepEqual([r.outcome, r.breaches, r.drift], ['EVALUATED', [], []]);
  assert.equal(r.decisions.find((d) => d.property_path === 'risk_flag')!.decision, 'PASS_ABSENT');
});

test('REGRESSION v2: serializer now returns risk_flag to the student -> EXPLICITLY_DENIED + PRESENT -> ALERT_BREACH', async () => {
  const g = await get(v2, '/api/students/101', 's101');
  assert.equal(g.status, 200);
  assert.equal((g.body as Record<string, unknown>).risk_flag, 'HIGH_ATTRITION_RISK');
  const r = ev(g, 's101|/api/students/101');
  assert.deepEqual(r.breaches, ['risk_flag']);
  assert.deepEqual(r.drift, []);
});

test('v2: the same risk_flag for faculty_a is ALLOWED (no finding); admin wildcard-allow also no finding', async () => {
  const f = ev(await get(v2, '/api/students/101', 'faculty_a'), 'faculty_a|/api/students/101');
  assert.deepEqual([f.breaches, f.drift], [[], []]);
  assert.equal(f.decisions.find((d) => d.property_path === 'risk_flag')!.decision, 'PASS_ALLOWED');
  const a = ev(await get(v2, '/api/students/101', 'admin1'), 'admin1|/api/students/101');
  assert.deepEqual(a.breaches, []);
  // and v1 faculty: allowed property absent
  const f1 = ev(await get(v1, '/api/students/101', 'faculty_a'), 'faculty_a|/api/students/101');
  assert.equal(f1.decisions.find((d) => d.property_path === 'risk_flag')!.decision, 'PASS_ALLOWED_ABSENT');
});

test('v2: grade_explanation on student marks is UNREVIEWED drift, not a breach; v1 has none', async () => {
  const r2 = ev(await get(v2, '/api/students/101/marks', 's101'), 's101|/api/students/101/marks');
  assert.deepEqual([r2.breaches, r2.drift, r2.drift_state], [[], ['grade_explanation'], 'ALERT_DRIFT']);
  const r1 = ev(await get(v1, '/api/students/101/marks', 's101'), 's101|/api/students/101/marks');
  assert.deepEqual([r1.breaches, r1.drift, r1.drift_state], [[], [], 'NO_DRIFT']);
  // faculty marks are untouched by the v2 grade_explanation change
  const rf = ev(await get(v2, '/api/students/101/marks', 'faculty_a'), 'faculty_a|/api/students/101/marks');
  assert.deepEqual([rf.breaches, rf.drift], [[], []]);
});

test('every DEMO-mode policy-covered response is clean on v1 (no breach, no drift) for all 9 policy keys', async () => {
  for (const key of Object.keys(policy)) {
    const [who, path] = key.split('|') as [Parameters<typeof get>[2], string];
    const g = await get(v1, path, who);
    assert.equal(g.status, 200, key);
    const r = ev(g, key);
    assert.deepEqual([key, r.outcome, r.breaches, r.drift], [key, 'EVALUATED', [], []]);
  }
});
