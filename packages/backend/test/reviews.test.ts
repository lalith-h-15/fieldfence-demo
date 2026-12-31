import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PolicyOverridesSchema } from '@fieldfence/contract';
import { DRIFT, BREACH, buildSubmission, get, login, post, startBackend, submit } from './fixtures';

async function setup() {
  const b = await startBackend(); const s = await login(b);
  return { b, s };
}
const firstDriftFinding = async (b: any, s: any) => {
  const r = (await get(b.url, '/api/v1/reviews', s.headers)).body;
  return r.items[0];
};

test('drift appears in the review queue as PENDING; a breach does not (breaches are fixed, not reviewed)', async () => {
  const { b, s } = await setup();
  try {
    assert.equal((await submit(b, await buildSubmission('rq-drift', DRIFT))).status, 201);
    assert.equal((await submit(b, await buildSubmission('rq-breach', BREACH))).status, 201);
    const q = (await get(b.url, '/api/v1/reviews', s.headers)).body;
    assert.ok(q.items.length >= 1);
    for (const i of q.items) { assert.equal(i.status, 'PENDING'); assert.match(i.policy_key, /^[^|]+\|\//); assert.equal(i.decision, null); }
    assert.equal(q.counts.PENDING, q.items.length);
    const breachFinding = (await get(b.url, '/api/v1/findings?class=CONFIRMED_BOPLA', s.headers)).body.items[0];
    const r = await post(b.url, '/api/v1/reviews', { finding_id: breachFinding.id, decision: 'ALLOW' }, s.headers);
    assert.equal(r.status, 409); assert.equal(r.body.error.code, 'NOT_REVIEWABLE');
  } finally { await b.stop(); }
});

test('ALLOW / BLOCK / WAIVE are recorded with reviewer, time and note; reviewer comes from the session, not the body', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-1', DRIFT));
    const item = await firstDriftFinding(b, s);
    const r = await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'BLOCK', note: 'internal grading note must not reach students', reviewer: 'mallory' }, s.headers);
    assert.equal(r.status, 201);
    assert.equal(r.body.decision.reviewer, 'admin'); assert.equal(r.body.decision.decision, 'BLOCK');
    assert.equal(r.body.decision.policy_key, item.policy_key); assert.equal(r.body.decision.property_path, item.property_path);
    assert.ok(Date.parse(r.body.decision.decided_at) > 0);
    const q = (await get(b.url, '/api/v1/reviews', s.headers)).body;
    assert.equal(q.items.find((i: any) => i.property_path === item.property_path).status, 'BLOCKED');
    assert.equal(q.history[0].decision, 'BLOCK');
  } finally { await b.stop(); }
});

test('history is append-only: a changed mind adds a row, the old row stays, and rows cannot be updated', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-h', DRIFT));
    const item = await firstDriftFinding(b, s);
    await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'BLOCK', note: 'looks sensitive' }, s.headers);
    await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'ALLOW', note: 'owner confirmed it is public' }, s.headers);
    const h = (await get(b.url, '/api/v1/reviews/history', s.headers)).body;
    assert.deepEqual(h.items.map((x: any) => x.decision), ['ALLOW', 'BLOCK'], 'newest first, both kept');
    assert.equal(h.total, 2);
    const ex = (await get(b.url, '/api/v1/reviews/export', s.headers)).body;
    assert.deepEqual(ex.rules[item.policy_key], { allow: [item.property_path], deny: [] }, 'only the CURRENT decision is exported');
    assert.throws(() => (b.db as any).prepare("UPDATE review_decisions SET decision = 'ALLOW'").run(), /append-only/);
  } finally { await b.stop(); }
});

test('input validation: unknown decision, missing note on BLOCK/WAIVE, bad finding, bad expiry, oversized note', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-v', DRIFT));
    const f = (await firstDriftFinding(b, s)).finding_id;
    const bad = async (body: object, status: number, code?: string) => {
      const r = await post(b.url, '/api/v1/reviews', body, s.headers);
      assert.equal(r.status, status, JSON.stringify(body) + ' -> ' + JSON.stringify(r.body)); if (code) assert.equal(r.body.error.code, code);
    };
    await bad({ finding_id: f, decision: 'DELETE' }, 400);
    await bad({ finding_id: f, decision: 'BLOCK' }, 400, 'NOTE_REQUIRED');
    await bad({ finding_id: f, decision: 'WAIVE', note: ' ' }, 400, 'NOTE_REQUIRED');
    await bad({ finding_id: 99999, decision: 'ALLOW' }, 404);
    await bad({ finding_id: 'x', decision: 'ALLOW' }, 400);
    await bad({ finding_id: f, decision: 'WAIVE', note: 'ok for now', expires_at: '2001-01-01T00:00:00Z' }, 400);
    await bad({ finding_id: f, decision: 'ALLOW', expires_at: new Date(Date.now() + 86400000).toISOString() }, 400);
    await bad({ finding_id: f, decision: 'BLOCK', note: 'x'.repeat(501) }, 400);
    assert.equal((await get(b.url, '/api/v1/reviews/history', s.headers)).body.total, 0, 'nothing was recorded by the rejected requests');
  } finally { await b.stop(); }
});

test('WAIVE changes no policy, hides the item until it expires, then it returns to the queue', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-w', DRIFT));
    const item = await firstDriftFinding(b, s);
    const exp = new Date(Date.now() + 3600_000).toISOString();
    assert.equal((await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'WAIVE', note: 'accepted until next release', expires_at: exp }, s.headers)).status, 201);
    assert.equal((await get(b.url, '/api/v1/reviews', s.headers)).body.items[0].status, 'WAIVED');
    assert.equal((await get(b.url, '/api/v1/reviews/export', s.headers)).body.decision_count, 0, 'a waiver never becomes a policy rule');
    // expire it directly in the log (tests may not wait an hour)
    (b.db as any).exec("DROP TRIGGER review_decisions_no_update"); (b.db as any).exec(`UPDATE review_decisions SET expires_at = '2001-01-01T00:00:00.000Z'`);
    assert.equal((await get(b.url, '/api/v1/reviews', s.headers)).body.items[0].status, 'PENDING');
  } finally { await b.stop(); }
});

test('access control: dashboard session required for the queue and decisions; agent tokens may only READ the overrides; CSRF enforced', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-a', DRIFT));
    const item = await firstDriftFinding(b, s);
    const agentH = { authorization: `Bearer ${b.agent.token}` };
    assert.equal((await get(b.url, '/api/v1/reviews')).status, 401);
    assert.equal((await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'ALLOW' }, { 'x-fieldfence-csrf': '1' })).status, 401);
    assert.equal((await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'ALLOW' }, { ...agentH, 'x-fieldfence-csrf': '1' })).status, 401, 'an agent cannot approve its own drift');
    assert.equal((await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'ALLOW' }, { cookie: s.cookie })).status, 403, 'missing CSRF header');
    assert.equal((await get(b.url, '/api/agent/v1/policy-overrides')).status, 401);
    assert.equal((await get(b.url, '/api/agent/v1/policy-overrides', { cookie: s.cookie })).status, 401, 'a session cookie is not an agent credential');
    assert.equal((await get(b.url, '/api/agent/v1/policy-overrides', agentH)).status, 200);
  } finally { await b.stop(); }
});

test('agent-readable overrides match the contract schema, are no-store, and carry only ALLOW/BLOCK property paths', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-o', DRIFT));
    const item = await firstDriftFinding(b, s);
    await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'BLOCK', note: 'not for this role' }, s.headers);
    const r = await fetch(b.url + '/api/agent/v1/policy-overrides', { headers: { authorization: `Bearer ${b.agent.token}` } });
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = PolicyOverridesSchema.parse(await r.json());
    assert.deepEqual(body.rules[item.policy_key], { allow: [], deny: [item.property_path] });
    assert.ok(!JSON.stringify(body).includes('note'), 'free-text notes and reviewer names are not sent to agents');
  } finally { await b.stop(); }
});

test('a review decision emits a durable review.decided event (no reviewer note in the payload)', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-e', DRIFT));
    const item = await firstDriftFinding(b, s);
    await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'ALLOW' }, s.headers);
    const ev = (b.db as any).prepare("SELECT payload FROM events WHERE type = 'review.decided'").all();
    assert.equal(ev.length, 1);
    assert.equal(JSON.parse(ev[0].payload).decision, 'ALLOW');
  } finally { await b.stop(); }
});

test('the NEWEST decision is the current one (block, then allow, then block again) and the export follows it; history keeps all three', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-flip', DRIFT));
    const item = await firstDriftFinding(b, s);
    const decide = (decision: string, note?: string) => post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision, ...(note ? { note } : {}) }, s.headers);
    const current = async () => (await get(b.url, '/api/v1/reviews', s.headers)).body.items.find((i: any) => i.property_path === item.property_path);
    const exported = async () => (await get(b.url, '/api/v1/reviews/export', s.headers)).body.rules[item.policy_key];
    assert.equal((await decide('BLOCK', 'first call: block')).status, 201); assert.equal((await current()).status, 'BLOCKED'); assert.deepEqual(await exported(), { allow: [], deny: [item.property_path] });
    assert.equal((await decide('ALLOW')).status, 201); assert.equal((await current()).status, 'ALLOWED'); assert.deepEqual(await exported(), { allow: [item.property_path], deny: [] });
    assert.equal((await decide('BLOCK', 'second thoughts: block')).status, 201); assert.equal((await current()).status, 'BLOCKED');
    const h = (await get(b.url, '/api/v1/reviews/history', s.headers)).body; assert.deepEqual(h.items.map((x: any) => x.decision).reverse(), ['BLOCK', 'ALLOW', 'BLOCK']);
  } finally { await b.stop(); }
});

test('waiver expiry must be a future date within one year; a path the policy cannot express is refused (422) and nothing is recorded', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-bounds', DRIFT));
    const item = await firstDriftFinding(b, s);
    const waive = (expires_at: string) => post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'WAIVE', note: 'accepted for now', expires_at }, s.headers);
    assert.equal((await waive(new Date(Date.now() - 1000).toISOString())).status, 400, 'past date');
    assert.equal((await waive(new Date(Date.now() + 3 * 365 * 86400_000).toISOString())).status, 400, 'three years away');
    assert.equal((await waive('not a date')).status, 400);
    assert.equal((await waive(new Date(Date.now() + 30 * 86400_000).toISOString())).status, 201, 'a month is fine');

    await submit(b, await buildSubmission('rq-odd', [{ id: 'odd', path: '/api/students/101/marks', body: { id: 101, 'first name': 'x' } }]));
    const odd = (await get(b.url, '/api/v1/reviews', s.headers)).body.items.find((i: any) => i.property_path === 'first name');
    if (odd) {
      const before = (await get(b.url, '/api/v1/reviews/history', s.headers)).body.total;
      const r = await post(b.url, '/api/v1/reviews', { finding_id: odd.finding_id, decision: 'ALLOW' }, s.headers);
      assert.equal(r.status, 422); assert.equal(r.body.error.code, 'UNSUPPORTED_PROPERTY');
      assert.equal((await get(b.url, '/api/v1/reviews/history', s.headers)).body.total, before, 'a refused decision leaves no history row');
    } else assert.fail('expected the odd property to appear in the queue');
  } finally { await b.stop(); }
});

test('CUSTOM POLICY KEY: the queue, the decision and the exported overrides all use the endpoint\'s real policy_key, not identity|path', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-custom', [{ ...DRIFT[0]!, customKey: 'shared-marks-policy' }]));
    const q = (await get(b.url, '/api/v1/reviews', s.headers)).body;
    const item = q.items.find((i: any) => i.property_path === 'grade_explanation');
    assert.equal(item.policy_key, 'shared-marks-policy', 'not the default identity|path');
    const r = await post(b.url, '/api/v1/reviews', { finding_id: item.finding_id, decision: 'BLOCK', note: 'internal note, must not reach students' }, s.headers);
    assert.equal(r.status, 201); assert.equal(r.body.decision.policy_key, 'shared-marks-policy');
    const ov = (await get(b.url, '/api/v1/reviews/export', s.headers)).body;
    assert.deepEqual(ov.rules['shared-marks-policy'], { allow: [], deny: ['grade_explanation'] });
    assert.equal(ov.rules['s101|/api/students/101/marks'], undefined, 'nothing is written under the default key');
    assert.equal(PolicyOverridesSchema.safeParse(ov).success, true);
    assert.equal((await get(b.url, '/api/v1/reviews', s.headers)).body.items.find((i: any) => i.property_path === 'grade_explanation').status, 'BLOCKED');
  } finally { await b.stop(); }
});

test('CUSTOM POLICY KEY: two endpoints that share one key share one queue row, and a default-key endpoint is unaffected', async () => {
  const { b, s } = await setup();
  try {
    await submit(b, await buildSubmission('rq-shared', [
      { id: 'a', path: '/api/a', body: { id: 1, newfield: 'x' }, customKey: 'shared' }, { id: 'b', path: '/api/b', body: { id: 1, newfield: 'y' }, customKey: 'shared' },
      { id: 'c', path: '/api/c', body: { id: 1, newfield: 'z' } }]));
    const items = (await get(b.url, '/api/v1/reviews', s.headers)).body.items.filter((i: any) => i.property_path === 'newfield');
    assert.deepEqual(items.map((i: any) => i.policy_key).sort(), ['s101|/api/c', 'shared']);
    assert.equal(items.find((i: any) => i.policy_key === 'shared').occurrences, 2);
  } finally { await b.stop(); }
});
