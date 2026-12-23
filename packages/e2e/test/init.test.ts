// `fieldfence-agent init` against the REAL target API: the draft must be valid, must not contain tokens, and the next run on it must be clean.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Stack, devChange, protectSerializer, restoreSerializer, runCli, PKG } from './harness';

let S: Stack;
before(async () => { protectSerializer(); devChange('reset'); S = new Stack(); await S.init(); await S.startTarget(); });
after(async () => { restoreSerializer(); await S?.stopAll(); });

test('INIT — drafts a valid policy from live role responses; no tokens written; refuses to overwrite; draft is valid, and role-specific fields are queued for review, not silently allowed', () => {
  const out = join(S.dir, 'draft');
  const args = ['init', '--base-url', S.targetUrl, '--identity', 's101=TARGET_TOKEN_S101', '--identity', 'faculty_a=TARGET_TOKEN_FACULTY_A', '--identity', 'admin1=TARGET_TOKEN_ADMIN1',
    '--path', '/api/students/101', '--path', '/api/students/101/marks', '--out-dir', out];
  const r = runCli(PKG('agent'), 'src/cli.ts', args, S.agentEnv()); assert.equal(r.code, 0, r.out);
  assert.deepEqual(readdirSync(out).sort(), ['agent.config.json', 'policy.json']);
  const text = readFileSync(join(out, 'agent.config.json'), 'utf-8') + readFileSync(join(out, 'policy.json'), 'utf-8') + r.out;
  for (const t of Object.values(S.targetTokens)) assert.ok(!text.includes(t), 'token value leaked into draft/output');
  const pol = JSON.parse(readFileSync(join(out, 'policy.json'), 'utf-8')); assert.ok(pol._draft, 'draft is clearly marked as needing human review');
  assert.ok(Object.keys(pol.rules).length >= 3);

  // never overwrites
  const again = runCli(PKG('agent'), 'src/cli.ts', args, S.agentEnv()); assert.equal(again.code, 2, again.out); assert.match(again.out, /never overwrites/);

  // the draft is accepted by the real config validator and a run against the unchanged API does not report a breach
  const run = runCli(PKG('agent'), 'src/cli.ts', ['run', '--config', join(out, 'agent.config.json'), '--run-label', 'init-draft'], S.agentEnv());
  // Observation is not authorization: fields only SOME roles see (faculty_remarks, admin_notes) are NOT auto-allowed, they surface for human review.
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /DRIFT: faculty_remarks/); assert.match(run.out, /DRIFT: admin_notes, faculty_remarks/);
  assert.match(run.out, /DRIFT=2\s+PASS=4/);
  assert.doesNotMatch(run.out, /CONFIRMED_BOPLA/);
  assert.ok(existsSync(join(out, 'policy.json')));
});
