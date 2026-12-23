import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SUBMISSION_BYTES } from '@fieldfence/contract';
import type { RunSubmission } from '@fieldfence/contract';
import { createAgent } from '../src/bootstrap';
import { BREACH, CLEAN, DRIFT, buildSubmission, count, get, login, post, startBackend, submit } from './fixtures';
import type { TestBackend } from './fixtures';

let b: TestBackend;
before(async () => { b = await startBackend(); });
after(async () => { await b.stop(); });

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

test('clean run: 201, persisted, no findings, no fabricated breach', async () => {
  const sub = await buildSubmission('clean-1', CLEAN);
  const r = await submit(b, sub);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual([r.body.duplicate, r.body.executions, r.body.findings], [false, 1, 0]);
  assert.equal(count(b.db, 'findings'), 0);
  const ex = b.db.prepare('SELECT verdict, agent_id FROM executions WHERE run_id = ?').get(sub.run.run_id) as { verdict: string; agent_id: string };
  assert.equal(ex.verdict, 'PASS'); assert.equal(ex.agent_id, b.agent.agentId, 'agent identity comes from the token');
});

test('confirmed BOPLA: finding + minimal evidence persisted; raw value NEVER stored anywhere', async () => {
  const sub = await buildSubmission('breach-1', BREACH);
  const r = await submit(b, sub);
  assert.equal(r.status, 201); assert.equal(r.body.findings, 1);
  const f = b.db.prepare("SELECT * FROM findings WHERE run_id = ?").get(sub.run.run_id) as Record<string, string>;
  assert.deepEqual([f.class, f.category, f.severity, f.property_path, f.policy_state, f.presence, f.identity, f.path], ['CONFIRMED_BOPLA', 'SECURITY', 'HIGH', 'risk_flag', 'EXPLICITLY_DENIED', 'PRESENT', 's101', '/api/students/101']);
  assert.match(f.explanation!, /EXPLICITLY_DENIED \+ PRESENT = confirmed breach/);
  const ev = JSON.parse((b.db.prepare('SELECT evidence_json FROM evidence WHERE finding_id = ?').get(f.id as unknown as number) as { evidence_json: string }).evidence_json);
  assert.equal(ev.fingerprint.algorithm, 'HMAC-SHA256'); assert.equal(ev.preview, null);
  // deep scan of EVERY table for the sentinel value
  for (const t of ['runs', 'executions', 'findings', 'evidence', 'events', 'agents', 'sessions', 'users']) {
    const dump = JSON.stringify(b.db.prepare(`SELECT * FROM ${t}`).all());
    assert.ok(!dump.includes('SECRET-SENTINEL-77'), `raw value found in ${t}`);
  }
});

test('drift is stored as DRIFT/REVIEW, never as a security finding', async () => {
  const sub = await buildSubmission('drift-1', DRIFT, {}); const r = await submit(b, sub);
  assert.equal(r.status, 201);
  const f = b.db.prepare('SELECT class, category, severity FROM findings WHERE run_id = ?').get(sub.run.run_id) as Record<string, string>;
  assert.deepEqual({ ...f }, { class: 'UNREVIEWED_DRIFT', category: 'DRIFT', severity: 'REVIEW' });
});

test('allowed property for another role produces no finding', async () => {
  const sub = await buildSubmission('allowed-1', [{ identity: 'faculty_a', path: '/api/students/101', body: { id: 1, name: 'x', risk_flag: 'v' }, policy: { allow: ['id', 'name', 'risk_flag'], deny: ['admin_notes'] } }]);
  const r = await submit(b, sub); assert.equal(r.status, 201); assert.equal(r.body.findings, 0);
});

test('operational errors, 5xx and failed status checks are never BOPLA/security findings', async () => {
  const sub = await buildSubmission('ops-1', [
    { id: 'five', path: '/a', status: 503, body: { secret: 'x' } },
    { id: 'wrong', path: '/b', status: 404, body: { secret: 'x' } },
    { id: 'html', path: '/c', status: 200, ct: 'text/html', body: 'x' },
    { id: 'bad', path: '/d', status: 200, body: [1, 2] },
  ]);
  const r = await submit(b, sub); assert.equal(r.status, 201, JSON.stringify(r.body));
  const rows = b.db.prepare('SELECT class, category FROM findings WHERE run_id = ? ORDER BY id').all(sub.run.run_id) as { class: string; category: string }[];
  assert.ok(rows.every((x) => x.class !== 'CONFIRMED_BOPLA' && x.category !== 'SECURITY'), JSON.stringify(rows));
  assert.ok(rows.some((x) => x.category === 'OPERATIONAL'));
  assert.ok(rows.some((x) => x.class === 'STATUS_ASSERTION_FAILED'));
});

test('BFLA and BOLA violations are classified distinctly from BOPLA', async () => {
  const sub = await buildSubmission('acl-1', [
    { id: 'bfla', path: '/admin', status: 200, expected_status: 403, denial_scope: 'FUNCTION', body: { id: 1 }, policy: null },
    { id: 'bola', path: '/s/102', status: 200, expected_status: 403, object_access: 'FOREIGN', body: { id: 102 }, policy: null },
  ]);
  const r = await submit(b, sub); assert.equal(r.status, 201, JSON.stringify(r.body));
  const cls = (b.db.prepare('SELECT class, severity FROM findings WHERE run_id = ? ORDER BY id').all(sub.run.run_id) as { class: string; severity: string }[]).map((x) => `${x.class}:${x.severity}`);
  assert.ok(cls.includes('BFLA_VIOLATION:CRITICAL')); assert.ok(cls.includes('BOLA_VIOLATION:HIGH'));
});

test('IDEMPOTENT: identical resubmission returns 200 duplicate:true and adds no rows and no events', async () => {
  const sub = await buildSubmission('idem-1', BREACH);
  const first = await submit(b, sub); assert.equal(first.status, 201);
  const before = ['runs', 'executions', 'findings', 'evidence', 'events'].map((t) => count(b.db, t));
  const again = await submit(b, sub);
  assert.equal(again.status, 200); assert.equal(again.body.duplicate, true); assert.equal(again.body.findings, first.body.findings);
  assert.deepEqual(['runs', 'executions', 'findings', 'evidence', 'events'].map((t) => count(b.db, t)), before);
});

test('same run_id with a DIFFERENT payload is a 409, and the original is untouched', async () => {
  const sub = await buildSubmission('conflict-1', CLEAN); await submit(b, sub);
  const tampered = await buildSubmission('conflict-1', BREACH); // same label => same run_id, different content
  assert.equal(tampered.run.run_id, sub.run.run_id);
  const r = await submit(b, tampered); assert.equal(r.status, 409); assert.equal(r.body.error.code, 'RUN_ID_CONFLICT');
  assert.equal((b.db.prepare('SELECT COUNT(*) n FROM findings WHERE run_id = ?').get(sub.run.run_id) as { n: number }).n, 0);
});

test('an agent cannot overwrite or probe another agent\'s run (same 409, no information leak)', async () => {
  const other = createAgent(b.db, 'other-agent', 'test');
  const sub = await buildSubmission('owned-1', CLEAN); await submit(b, sub);
  const r = await submit(b, sub, {}, other.token);
  assert.equal(r.status, 409); assert.equal(r.body.error.code, 'RUN_ID_CONFLICT');
  assert.equal((b.db.prepare('SELECT agent_id FROM runs WHERE run_id = ?').get(sub.run.run_id) as { agent_id: string }).agent_id, b.agent.agentId);
});

test('a payload cannot claim another agent identity (strict contract rejects extra fields)', async () => {
  const sub = clone(await buildSubmission('spoof-1', CLEAN)) as any;
  sub.run.agent_id = 'ag_000000000000'; let r = await submit(b, sub); assert.equal(r.status, 400); assert.equal(r.body.error.code, 'INVALID_PAYLOAD');
  const sub2 = clone(await buildSubmission('spoof-2', CLEAN)) as any; sub2.agent_id = 'ag_000000000000'; r = await submit(b, sub2); assert.equal(r.status, 400);
});

test('response bodies cannot be smuggled: unknown fields are rejected', async () => {
  const sub = clone(await buildSubmission('body-1', BREACH)) as any;
  sub.results[0].body = { secret: 'x' }; assert.equal((await submit(b, sub)).status, 400);
  const sub2 = clone(await buildSubmission('body-2', BREACH)) as any; sub2.results[0].evidence[0].value = 'raw'; assert.equal((await submit(b, sub2)).status, 400);
});

test('malformed input: invalid JSON 400, wrong content-type 415, empty 400, bad ids 400', async () => {
  const h = { authorization: `Bearer ${b.agent.token}` };
  assert.equal((await post(b.url, '/api/agent/v1/runs', '{not json', h)).body.error.code, 'INVALID_JSON');
  const wrong = await fetch(b.url + '/api/agent/v1/runs', { method: 'POST', headers: { ...h, 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(wrong.status, 415);
  assert.equal((await post(b.url, '/api/agent/v1/runs', '', h)).status, 400);
  const sub = clone(await buildSubmission('badid-1', CLEAN)); sub.run.run_id = 'run_zzzz';
  const r = await submit(b, sub); assert.equal(r.status, 400); assert.ok(Array.isArray(r.body.error.details));
});

test('payload size limit: > MAX_SUBMISSION_BYTES is 413 and nothing is stored', async () => {
  const before = count(b.db, 'runs');
  const huge = JSON.stringify({ pad: 'x'.repeat(MAX_SUBMISSION_BYTES + 5000) });
  const r = await post(b.url, '/api/agent/v1/runs', huge, { authorization: `Bearer ${b.agent.token}` });
  assert.equal(r.status, 413); assert.equal(r.body.error.code, 'PAYLOAD_TOO_LARGE'); assert.equal(count(b.db, 'runs'), before);
});

test('Idempotency-Key must equal run_id', async () => {
  const sub = await buildSubmission('idemkey-1', CLEAN);
  const r = await submit(b, sub, { 'idempotency-key': 'run_0000000000000000' }); assert.equal(r.status, 400); assert.equal(r.body.error.code, 'IDEMPOTENCY_KEY_MISMATCH');
});

// ---- the backend does NOT trust the agent's classification: every lie below must be rejected with 422 ----
const lies: [string, (s: any) => void][] = [
  ['verdict says PASS although a breach is listed', (s) => { s.results[0].verdict = 'PASS'; s.results[0].exit_code = 0; }],
  ['breach decision relabelled as pass', (s) => { const o = s.results[0].bopla.observations.find((x: any) => x.decision === 'ALERT_BREACH'); o.decision = 'PASS_ALLOWED'; }],
  ['policy_state EXPLICITLY_DENIED downgraded to ALLOWED while keeping ALERT_BREACH', (s) => { s.results[0].bopla.observations.find((x: any) => x.decision === 'ALERT_BREACH').policy_state = 'ALLOWED'; }],
  ['breaches list emptied', (s) => { s.results[0].bopla.breaches = []; }],
  ['fabricated breach added to the list only', (s) => { s.results[0].bopla.breaches.push('invented'); }],
  ['evidence removed', (s) => { s.results[0].evidence = []; }],
  ['exit code 0 with a confirmed breach', (s) => { s.results[0].exit_code = 0; }],
  ['BOPLA evaluated for an actual non-2xx status', (s) => { s.results[0].http.status = 403; }],
  ['execution run_id differs from run.run_id', (s) => { s.results[0].run_id = 'run_ffffffffffffffff'; }],
  ['duplicate execution ids in one submission', (s) => { s.results.push(JSON.parse(JSON.stringify(s.results[0]))); }],
  ['timestamps in the far future', (s) => { s.run.started_at = '2099-01-01T00:00:00.000Z'; s.run.finished_at = '2099-01-01T00:00:01.000Z'; }],
  ['finished before started', (s) => { s.run.finished_at = '2000-01-01T00:00:00.000Z'; }],
];
for (const [name, mutate] of lies) {
  test(`rejects inconsistent claim: ${name}`, async () => {
    const sub = clone(await buildSubmission('lie-' + name.length + name.slice(0, 6), BREACH)) as any;
    mutate(sub);
    const before = count(b.db, 'runs');
    const r = await submit(b, sub, { 'idempotency-key': sub.run.run_id });
    assert.ok([400, 422].includes(r.status), `${name}: got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(count(b.db, 'runs'), before, 'nothing may be persisted');
  });
}

test('drift cannot be promoted: a DRIFT claim whose decision is ALERT_BREACH is rejected', async () => {
  const sub = clone(await buildSubmission('promote-1', DRIFT)) as any;
  const o = sub.results[0].bopla.observations.find((x: any) => x.decision === 'ALERT_DRIFT'); o.decision = 'ALERT_BREACH';
  sub.results[0].bopla.breaches = [o.property_path]; sub.results[0].bopla.drift = []; sub.results[0].bopla.drift_state = 'NO_DRIFT';
  assert.equal((await submit(b, sub)).status, 422);
});

test('ATOMIC: a failure in the middle of ingest rolls back the run, executions, findings and events', async () => {
  b.db.exec("CREATE TRIGGER boom BEFORE INSERT ON evidence BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END");
  try {
    const sub = await buildSubmission('atomic-1', BREACH);
    const before = ['runs', 'executions', 'findings', 'evidence', 'events'].map((t) => count(b.db, t));
    const r = await submit(b, sub);
    assert.equal(r.status, 500); assert.equal(r.body.error.code, 'INTERNAL');
    assert.ok(!JSON.stringify(r.body).includes('simulated'), 'internal error text must not leak');
    assert.deepEqual(['runs', 'executions', 'findings', 'evidence', 'events'].map((t) => count(b.db, t)), before);
  } finally { b.db.exec('DROP TRIGGER boom'); }
  const again = await submit(b, await buildSubmission('atomic-1', BREACH));
  assert.equal(again.status, 201, 'after the fault clears the same run can be submitted');
});

test('events are persisted in the same transaction: one run.ingested + one finding.created per finding', async () => {
  const sub = await buildSubmission('events-1', BREACH); const s0 = count(b.db, 'events');
  await submit(b, sub);
  const rows = b.db.prepare('SELECT type FROM events ORDER BY seq DESC LIMIT 2').all() as { type: string }[];
  assert.equal(count(b.db, 'events'), s0 + 2); assert.deepEqual(rows.map((r) => r.type).sort(), ['finding.created', 'run.ingested']);
});

test('agent last_seen is updated by a submission and visible to the dashboard', async () => {
  const s = await login(b);
  const r = await get(b.url, '/api/v1/agents', s.headers);
  const a = r.body.items.find((x: any) => x.id === b.agent.agentId);
  assert.equal(a.status, 'ONLINE'); assert.ok(a.last_seen_at); assert.ok(a.runs >= 1);
});

test('idempotency is independent of JSON formatting and key order (canonical payload hash)', async () => {
  const b2 = await startBackend();
  try {
    const sub = await buildSubmission('canon-1', CLEAN);
    assert.equal((await submit(b2, sub)).status, 201);
    const headers = { authorization: `Bearer ${b2.agent.token}`, 'idempotency-key': sub.run.run_id };
    const pretty = await post(b2.url, '/api/agent/v1/runs', JSON.stringify(sub, null, 4), headers); assert.equal(pretty.status, 200); assert.equal(pretty.body.duplicate, true);
    const reordered = JSON.stringify({ results: sub.results, run: Object.fromEntries(Object.entries(sub.run).reverse()), schema_version: sub.schema_version });
    assert.equal((await post(b2.url, '/api/agent/v1/runs', reordered, headers)).status, 200);
    assert.equal(count(b2.db, 'runs'), 1);
  } finally { await b2.stop(); }
});

test('a PASS or DRIFT verdict with a non-zero exit code is rejected (clean and drift runs)', async () => {
  for (const [label, items] of [['exit-clean', CLEAN], ['exit-drift', DRIFT]] as const) {
    const sub = clone(await buildSubmission(label, items)) as any;
    assert.ok(['PASS', 'DRIFT'].includes(sub.results[0].verdict));
    sub.results[0].exit_code = 1;
    const r = await submit(b, sub); assert.equal(r.status, 422, label + ' ' + JSON.stringify(r.body).slice(0, 200));
    assert.match(JSON.stringify(r.body), /requires exit_code 0/);
  }
});

test('a 5xx response can never be reported as a clean or breach status result', async () => {
  const sub = clone(await buildSubmission('five-xx', [{ id: 'boom', path: '/api/students/101', status: 500, body: { error: 'x' }, policy: null }])) as any;
  const res = sub.results[0];
  assert.equal(res.http.status, 500); assert.equal(res.operational_error?.code, 'HTTP_SERVER_ERROR');
  assert.equal((await submit(b, clone(sub))).status, 201, 'the honest 5xx report is accepted as an operational error');
  const lie = clone(await buildSubmission('five-xx-lie', [{ id: 'boom2', path: '/api/students/101', status: 500, body: { error: 'x' }, policy: null }])) as any;
  lie.results[0].status_result = 'STATUS_MATCH';
  const r = await submit(b, lie); assert.equal(r.status, 422, JSON.stringify(r.body).slice(0, 300));
  assert.match(JSON.stringify(r.body), /5xx response cannot be classified/);
});
