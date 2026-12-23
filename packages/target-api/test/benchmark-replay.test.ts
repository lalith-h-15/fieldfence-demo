// Replays EVERY execution of the frozen extended manifest (62) against a real HTTP server for its
// version, in BENCHMARK mode (seeded defects on). Actual HTTP status + actual JSON body go through
// the verified engine. This is the check that the target API "implements the response policies
// consistently with the frozen benchmark".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateResponse } from '@fieldfence/engine';
import type { BoplaDecision, PolicyState, Presence, RolePolicy } from '@fieldfence/engine';
import { VARIANTS, get, start } from './helpers';
import type { Running } from './helpers';
import type { Identity } from '../src/types';

interface Prop { property_path: string; policy_state: PolicyState; expected_presence: Presence; expected_decision: BoplaDecision }
interface Exec {
  execution_id: string; case_id: string; version: 'v1' | 'v2'; endpoint: string; identity: Identity['name'];
  expected_http_status: number; actual_seeded_status?: number; bopla_properties: Prop[];
}
const root = join(__dirname, '..', '..', '..');
const manifest = JSON.parse(readFileSync(join(root, 'packages/engine/frozen/manifest.extended.json'), 'utf-8')) as { executions: Exec[] };
const policy = JSON.parse(readFileSync(join(root, 'demo/policy.json'), 'utf-8')).rules as Record<string, RolePolicy>;

const servers = {} as Record<'v1' | 'v2', Running>;
before(async () => { servers.v1 = await start(VARIANTS.v1, true); servers.v2 = await start(VARIANTS.v2, true); });
after(async () => { await servers.v1.close(); await servers.v2.close(); });

test('manifest sanity: 62 executions loaded', () => assert.equal(manifest.executions.length, 62));

test('all 62 executions: real HTTP status equals the manifest (actual_seeded_status ?? expected_http_status)', async () => {
  const mismatches: string[] = [];
  for (const x of manifest.executions) {
    const want = x.actual_seeded_status ?? x.expected_http_status;
    const got = await get(servers[x.version], x.endpoint, x.identity);
    if (got.status !== want) mismatches.push(`${x.execution_id}: want ${want} got ${got.status}`);
  }
  assert.deepEqual(mismatches, []);
});

test('all 44 declared BOPLA property expectations are reproduced from real responses', async () => {
  let checked = 0;
  for (const x of manifest.executions.filter((e) => e.bopla_properties.length > 0)) {
    const got = await get(servers[x.version], x.endpoint, x.identity);
    const key = `${x.identity}|${x.endpoint}`;
    assert.ok(policy[key], `no demo policy for ${key}`);
    const res = evaluateResponse({ response: got, rolePolicy: policy[key]!, universe: x.bopla_properties.map((p) => p.property_path) });
    assert.equal(res.outcome, 'EVALUATED', x.execution_id);
    for (const p of x.bopla_properties) {
      const d = res.decisions.find((r) => r.property_path === p.property_path);
      assert.ok(d, `${x.execution_id}: no decision for ${p.property_path}`);
      assert.deepEqual([d.policy_state, d.presence, d.decision], [p.policy_state, p.expected_presence, p.expected_decision], `${x.execution_id} ${p.property_path}`);
      checked++;
    }
  }
  assert.equal(checked, 44);
});

test('whole-response check: breaches and drift per (version, identity, endpoint) equal exactly what the manifest declares (no extra, no missing)', async () => {
  const groups = new Map<string, { want: { breach: Set<string>; drift: Set<string> }; ex: Exec }>();
  for (const x of manifest.executions.filter((e) => e.bopla_properties.length > 0)) {
    const k = `${x.version}|${x.identity}|${x.endpoint}`;
    const g = groups.get(k) ?? { want: { breach: new Set<string>(), drift: new Set<string>() }, ex: x };
    for (const p of x.bopla_properties) {
      if (p.expected_decision === 'ALERT_BREACH') g.want.breach.add(p.property_path);
      if (p.expected_decision === 'ALERT_DRIFT') g.want.drift.add(p.property_path);
    }
    groups.set(k, g);
  }
  for (const [k, { want, ex }] of groups) {
    const got = await get(servers[ex.version], ex.endpoint, ex.identity);
    const res = evaluateResponse({ response: got, rolePolicy: policy[`${ex.identity}|${ex.endpoint}`]! });
    assert.deepEqual([k, [...res.breaches].sort()], [k, [...want.breach].sort()]);
    assert.deepEqual([k, [...res.drift].sort()], [k, [...want.drift].sort()]);
  }
  assert.equal(groups.size, 18);
});

test('seeded BFLA/BOLA defects are really served as 200 in benchmark mode (F01, O01, O02), 403 for guards G01-G04', async () => {
  const s = servers.v1;
  assert.equal((await get(s, '/api/admin/students/101', 'faculty_a')).status, 200); // F01
  assert.equal((await get(s, '/api/students/102', 's101')).status, 200);            // O01
  assert.equal((await get(s, '/api/faculty/classes/202', 'faculty_a')).status, 200); // O02
  assert.equal((await get(s, '/api/admin/students/101', 's101')).status, 403);       // G01
  assert.equal((await get(s, '/api/faculty/classes/201', 's101')).status, 403);      // G02
  assert.equal((await get(s, '/api/students/102/marks', 's101')).status, 403);       // G03
  assert.equal((await get(s, '/api/students/101', 'faculty_b')).status, 403);        // G04
});

test('repeatability: two full passes over all 62 executions return identical bodies', async () => {
  const pass = async () => {
    const out: unknown[] = [];
    for (const x of manifest.executions) out.push((await get(servers[x.version], x.endpoint, x.identity)).body);
    return JSON.stringify(out);
  };
  assert.equal(await pass(), await pass());
});
