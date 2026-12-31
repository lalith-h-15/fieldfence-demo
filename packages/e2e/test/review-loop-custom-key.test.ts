// End-to-end with a CUSTOM policy_key (not identity|path): drift -> queue shows the custom key -> BLOCK -> agent applies it -> CI red -> ALLOW -> green.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { Stack, devChange, protectSerializer, restoreSerializer } from './harness';

const DEFAULT_KEY = 's101|/api/students/101/marks'; const CUSTOM = 'custom-student-marks';
let S: Stack;
before(async () => {
  protectSerializer(); devChange('reset'); S = new Stack(); await S.init();
  const cfgPath = join(S.dir, 'agent.config.json'); const polPath = join(S.dir, 'policy.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf-8')); const pol = JSON.parse(readFileSync(polPath, 'utf-8'));
  const ep = cfg.endpoints.find((e: any) => e.policy_key === DEFAULT_KEY); assert.ok(ep, 'demo endpoint present'); ep.policy_key = CUSTOM;
  pol.rules[CUSTOM] = pol.rules[DEFAULT_KEY]; delete pol.rules[DEFAULT_KEY];
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2)); writeFileSync(polPath, JSON.stringify(pol, null, 2));
  await S.startTarget(); await S.startBackend(); await S.login();
});
after(async () => { restoreSerializer(); await S?.stopAll(); });

async function post(path: string, body: unknown) {
  const r = await fetch(S.backendUrl + '/api/v1' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fieldfence-csrf': '1', cookie: S.cookie }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}

test('REVIEW LOOP with a custom policy_key — Block fails the build, Allow makes it green', async () => {
  assert.equal(devChange('add', 'grade_explanation').status, 0); await S.restartTarget();
  const first = S.agent('ck-1', ['--apply-reviews']); assert.equal(first.code, 0, first.out); assert.match(first.out, /DRIFT: grade_explanation/);
  const item = (await S.api('/reviews')).items.find((i: any) => i.property_path === 'grade_explanation');
  assert.equal(item.policy_key, CUSTOM, 'the queue addresses the endpoint\'s real policy key');
  assert.equal((await post('/reviews', { finding_id: item.finding_id, decision: 'BLOCK', note: 'internal grading note' })).status, 201);
  const exp = await (await fetch(S.backendUrl + '/api/v1/reviews/export', { headers: { cookie: S.cookie } })).json() as any;
  assert.deepEqual(Object.keys(exp.rules), [CUSTOM]);
  const red = S.agent('ck-2-blocked', ['--apply-reviews']); assert.equal(red.code, 1, red.out); assert.match(red.out, /BOPLA|breach|denied/i);
  assert.equal((await post('/reviews', { finding_id: item.finding_id, decision: 'ALLOW', note: 'approved' })).status, 201);
  const green = S.agent('ck-3-allowed', ['--apply-reviews']); assert.equal(green.code, 0, green.out); assert.doesNotMatch(green.out, /DRIFT: grade_explanation/);
  devChange('reset');
});
