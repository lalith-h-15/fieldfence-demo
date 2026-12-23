// End-to-end: drift -> Review queue -> Block/Allow -> agent --apply-reviews -> CI exit code. Real processes, real HTTP, real SQLite.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { Stack, devChange, protectSerializer, restoreSerializer } from './harness';

let S: Stack;
before(async () => { protectSerializer(); devChange('reset'); S = new Stack(); await S.init(); await S.startTarget(); await S.startBackend(); await S.login(); });
after(async () => { restoreSerializer(); await S?.stopAll(); });

async function post(path: string, body: unknown) {
  const r = await fetch(S.backendUrl + '/api/v1' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fieldfence-csrf': '1', cookie: S.cookie }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}

test('REVIEW LOOP — new field → queue → BLOCK fails the build → ALLOW makes it green again, with a full history', async () => {
  assert.equal(devChange('add', 'grade_explanation').status, 0); await S.restartTarget();

  // 1. A new field appears: drift only. Exit 0 (reported, not a confirmed vulnerability).
  const first = S.agent('rl-1', ['--apply-reviews']); assert.equal(first.code, 0, first.out); assert.match(first.out, /DRIFT: grade_explanation/);
  let q = await S.api('/reviews'); assert.equal(q.counts.PENDING, 1); const item = q.items[0]; assert.equal(item.property_path, 'grade_explanation'); assert.equal(item.status, 'PENDING');

  // 2. BLOCK needs a reason.
  assert.equal((await post('/reviews', { finding_id: item.finding_id, decision: 'BLOCK' })).status, 400);
  const blocked = await post('/reviews', { finding_id: item.finding_id, decision: 'BLOCK', note: 'internal grading note must not reach students', reviewer: 'mallory' });
  assert.equal(blocked.status, 201); assert.equal(blocked.body.decision.reviewer, 'admin', 'reviewer comes from the session, never from the request body');

  // 3. Without --apply-reviews nothing changes (the policy file is the source of truth). With it: confirmed breach, CI red.
  assert.equal(S.agent('rl-2-plain').code, 0);
  const red = S.agent('rl-3-blocked', ['--apply-reviews']); assert.equal(red.code, 1, red.out); assert.match(red.out, /BOPLA|breach|denied/i);
  const sec = await S.api('/findings?category=SECURITY&status=active'); assert.equal(sec.total, 1); assert.equal(sec.items[0].property_path, 'grade_explanation');

  // 4. Exported file mode gives the same verdict offline (no backend needed at decision time).
  const exp = await (await fetch(S.backendUrl + '/api/v1/reviews/export', { headers: { cookie: S.cookie } })).json();
  const file = join(S.dir, 'overrides.json'); writeFileSync(file, JSON.stringify(exp));
  const redFile = S.agent('rl-4-file', ['--policy-overrides', file]); assert.equal(redFile.code, 1, redFile.out);

  // 5. Reviewer changes their mind: ALLOW. The field is now approved, the build is green, and the history keeps both decisions.
  assert.equal((await post('/reviews', { finding_id: item.finding_id, decision: 'ALLOW', note: 'approved by product' })).status, 201);
  const green = S.agent('rl-5-allowed', ['--apply-reviews']); assert.equal(green.code, 0, green.out); assert.doesNotMatch(green.out, /DRIFT: grade_explanation/);
  const h = await S.api('/reviews/history'); assert.deepEqual(h.items.map((x: any) => x.decision).reverse(), ['BLOCK', 'ALLOW']); assert.ok(h.items.every((x: any) => x.reviewer === 'admin' && x.decided_at));

  // 6. Fail closed: if the review list cannot be fetched the agent must NOT silently run with a stale policy.
  await S.stopBackend();
  const closed = S.agent('rl-6-down', ['--apply-reviews']); assert.equal(closed.code, 3, closed.out); assert.match(closed.out, /stale policy/i);
  devChange('reset');
});
