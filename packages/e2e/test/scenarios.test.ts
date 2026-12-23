// Scenarios 1-6 of the completion mandate, run against real processes: target API <- agent CLI -> backend (SQLite) -> SSE client.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Stack, SseClient, devChange, protectSerializer, restoreSerializer, sleep } from './harness';

const SECRETS = ['HIGH_ATTRITION_RISK', 'Curved by +4 after moderation'];
let S: Stack; let sse: SseClient; let seenAll = '';

before(async () => {
  protectSerializer(); devChange('reset');
  S = new Stack(); await S.init(); await S.startTarget(); await S.startBackend(); await S.login();
  sse = new SseClient(S.backendUrl + '/api/v1/events', { cookie: S.cookie }); await sse.connect(); await sse.waitFor((e) => e.some((x) => x.event === 'hello'));
});
after(async () => { sse?.close(); restoreSerializer(); await S?.stopAll(); });

const active = async (q = '') => (await S.api<{ items: any[]; total: number }>(`/findings?status=active${q}`));

test('SCENARIO 1 — clean run: exit 0, 13 PASS, zero findings, dashboard sees it live', async () => {
  const r = S.agent('e2e-clean'); assert.equal(r.code, 0, r.out);
  assert.match(r.out, /PASS=13/);
  await sse.waitFor((e) => e.some((x) => x.event === 'run.ingested'));
  const o = await S.api('/overview');
  assert.equal(o.totals.executions, 13); assert.equal(o.totals.passed, 13);
  assert.equal(o.findings.confirmed_security_active, 0); assert.equal(o.findings.unreviewed_drift_active, 0);
  assert.equal(o.targets[0].health, 'REACHABLE'); assert.equal(o.targets[0].target_meta.serializer, 'v1');
  assert.equal((await S.api('/executions')).total, 13);
});

test('SCENARIO 2 — BOPLA via risk_flag: exit 1, exactly one confirmed finding for the student identity, live event, no raw value anywhere', async () => {
  assert.equal(devChange('add', 'risk_flag').status, 0); await S.restartTarget();
  const before = sse.events.length;
  const r = S.agent('e2e-breach'); assert.equal(r.code, 1, r.out);
  assert.match(r.out, /BREACH: risk_flag/);
  await sse.waitFor((e) => e.slice(before).some((x) => x.event === 'finding.created'));
  const f = await active();
  assert.equal(f.total, 1, JSON.stringify(f.items.map((i) => i.class + i.property_path)));
  const x = f.items[0];
  assert.deepEqual([x.class, x.category, x.severity, x.identity, x.path, x.property_path, x.policy_state, x.presence, x.active], ['CONFIRMED_BOPLA', 'SECURITY', 'HIGH', 's101', '/api/students/101', 'risk_flag', 'EXPLICITLY_DENIED', 'PRESENT', true]);
  const live = sse.events.slice(before).find((e) => e.event === 'finding.created')!.data;
  assert.equal(live.class, 'CONFIRMED_BOPLA'); assert.equal(live.property_path, 'risk_flag');
  const o = await S.api('/overview'); assert.equal(o.findings.confirmed_security_active, 1); assert.deepEqual(o.targets[0].target_meta.added_fields, ['risk_flag']);
  const d = await S.api(`/findings/${x.id}`); assert.equal(d.evidence.fingerprint.algorithm, 'HMAC-SHA256'); assert.equal(d.evidence.preview, null);
  seenAll += r.out + JSON.stringify(sse.events) + JSON.stringify(f) + JSON.stringify(d) + JSON.stringify(o);
});

test('SCENARIO 4 — allowed role control: faculty may see risk_flag, so the same leak is NOT a finding for faculty/admin', async () => {
  const ex = await S.api<{ items: any[] }>('/executions?q=api/students/101&limit=100');
  const byId = Object.fromEntries(ex.items.filter((e) => e.run_label === 'e2e-breach').map((e) => [e.endpoint_id, e]));
  assert.equal(byId['student-self'].verdict, 'CONFIRMED_BOPLA');
  assert.equal(byId['faculty-student'].verdict, 'PASS'); assert.equal(byId['faculty-student'].finding_count, 0);
  assert.equal(byId['admin-student'].verdict, 'PASS');
  const all = await S.api<{ items: any[] }>('/findings?view=all&limit=200'); assert.ok(all.items.every((f) => f.identity === 's101'));
});

test('FIXING the leak resolves the finding (history kept, no longer active)', async () => {
  devChange('reset'); await S.restartTarget();
  const r = S.agent('e2e-fixed'); assert.equal(r.code, 0, r.out);
  assert.equal((await active()).total, 0);
  const resolved = await S.api('/findings?status=resolved'); assert.equal(resolved.total, 1); assert.equal(resolved.items[0].active, false);
  const o = await S.api('/overview'); assert.equal(o.findings.confirmed_security_active, 0); assert.equal(o.findings.confirmed_security_all_time, 1);
});

test('SCENARIO 3 — drift via grade_explanation: reported as DRIFT/REVIEW, exit 0 by default, never a confirmed vulnerability; --fail-on-drift exits 1', async () => {
  assert.equal(devChange('add', 'grade_explanation').status, 0); await S.restartTarget();
  const r = S.agent('e2e-drift'); assert.equal(r.code, 0, r.out);
  assert.match(r.out, /DRIFT: grade_explanation/);
  const f = await active(); assert.equal(f.total, 1);
  assert.deepEqual([f.items[0].class, f.items[0].category, f.items[0].severity, f.items[0].policy_state, f.items[0].property_path], ['UNREVIEWED_DRIFT', 'DRIFT', 'REVIEW', 'UNREVIEWED', 'grade_explanation']);
  const o = await S.api('/overview'); assert.equal(o.findings.confirmed_security_active, 0); assert.equal(o.findings.unreviewed_drift_active, 1);
  const strict = S.agent('e2e-drift-strict', ['--fail-on-drift']); assert.equal(strict.code, 1, strict.out);
  assert.equal((await S.api('/findings?category=SECURITY&status=active')).total, 0, 'strict mode changes the exit code only, never the classification');
  seenAll += r.out + JSON.stringify(f);
  devChange('reset'); await S.restartTarget();
});

test('target down: operational errors are recorded as OPERATIONAL, never as security findings', async () => {
  await S.target!.stop();
  const r = S.agent('e2e-target-down'); assert.equal(r.code, 3, r.out);
  const o = await S.api('/overview'); assert.equal(o.findings.confirmed_security_active, 0);
  const t = o.targets[0]; assert.equal(t.health, 'UNREACHABLE');
  const ex = await S.api<{ items: any[] }>('/executions?verdict=OPERATIONAL_ERROR&limit=100'); assert.equal(ex.items.length, 13);
  assert.equal((await S.api('/findings?category=SECURITY&view=all&status=active')).total, 0);
  await S.startTarget();
});

test('SCENARIO 5 — dashboard disconnect/recovery: the stream drops with the backend, resumes from Last-Event-ID with no loss and no duplicates', async () => {
  const c = new SseClient(S.backendUrl + '/api/v1/events', { cookie: S.cookie }); await c.connect(); await c.waitFor((e) => e.length > 0);
  assert.equal(S.agent('e2e-s5-before').code, 0); await c.waitFor((e) => e.some((x) => x.event === 'run.ingested' && x.data.run_label === 'e2e-s5-before'));
  const cursor = c.lastId!; assert.ok(cursor);
  await S.stopBackend(); await c.waitEnded();                                   // dashboard sees the disconnect
  const down = S.agent('e2e-s5-while-down'); assert.equal(down.code, 4, down.out); // agent cannot submit: exit 4, run not lost silently
  await S.startBackend();
  const c2 = new SseClient(S.backendUrl + '/api/v1/events', { cookie: S.cookie, 'last-event-id': cursor }); await c2.connect();
  const retry = S.agent('e2e-s5-while-down'); assert.equal(retry.code, 0, retry.out); // same label -> same run id, submitted once the backend is back
  await c2.waitFor((e) => e.some((x) => x.event === 'run.ingested' && x.data.run_label === 'e2e-s5-while-down'));
  assert.ok(!c2.events.some((e) => e.event === 'reset' || e.event === 'hello'), 'resumed, not reset');
  const ids = c2.events.map((e) => Number(e.id)); assert.ok(ids.every((i) => i > Number(cursor))); assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(c2.events.filter((e) => e.event === 'run.ingested').map((e) => e.data.run_id)).size, c2.events.filter((e) => e.event === 'run.ingested').length);
  c.close(); c2.close();
  sse.close(); sse = new SseClient(S.backendUrl + '/api/v1/events', { cookie: S.cookie }); await sse.connect();
});

test('SCENARIO 6 — backend restart persistence: everything survives, same agent token works, replays are duplicates', async () => {
  const count = async () => { const o = await S.api('/overview?mode=all'); const sys = await S.api('/system'); return { exec: o.totals.executions, rows: sys.database.rows }; };
  const before = await count(); const findingsBefore = (await S.api('/findings?view=all&status=all&limit=200')).total;
  await S.stopBackend(); await S.startBackend(); await S.login();
  const after = await count(); assert.deepEqual(after.rows, before.rows); assert.equal(after.exec, before.exec);
  assert.equal((await S.api('/findings?view=all&status=all&limit=200')).total, findingsBefore);
  // An identical payload re-sent after the restart is recognised as a duplicate (200), not stored twice.
  const out = join(S.dir, 'dup.json'); const run = S.agent('e2e-dup-source', ['--out', out]); assert.equal(run.code, 0, run.out);
  const rowsAfterRun = (await count()).rows;
  const post = (body: string) => fetch(S.backendUrl + '/api/agent/v1/runs', { method: 'POST', headers: { authorization: `Bearer ${S.agentToken}`, 'content-type': 'application/json', 'idempotency-key': JSON.parse(body).run.run_id }, body });
  const body = readFileSync(out, 'utf-8');
  // (the first submission used the agent that is still active at this point in the file order)
  const dup = await post(body); assert.equal(dup.status, 200); assert.equal((await dup.json()).duplicate, true);
  await S.stopBackend(); await S.startBackend();
  const dup2 = await post(body); assert.equal(dup2.status, 200, 'still a duplicate after another restart');
  assert.deepEqual((await count()).rows, rowsAfterRun, 'duplicates add nothing');
  // Same label but different content = conflict, never a silent overwrite.
  const clash = await post(JSON.stringify({ ...JSON.parse(body), run: { ...JSON.parse(body).run, run_label: 'tampered' } })); assert.ok([409, 422].includes(clash.status), String(clash.status));
});

test('no raw leaked value is present in any API response, SSE event, agent output or on disk (db, wal)', async () => {
  const disk = [S.dbPath, S.dbPath + '-wal'].filter((p) => existsSync(p)).map((p) => readFileSync(p).toString('latin1')).join('');
  assert.ok(statSync(S.dbPath).size > 0);
  for (const s of SECRETS) {
    assert.ok(!seenAll.includes(s), `"${s}" found in captured outputs`);
    assert.ok(!disk.includes(s), `"${s}" found in the SQLite files`);
    assert.ok(!S.backend!.log().includes(s), 'backend log');
  }
  for (const t of Object.values(S.targetTokens)) { assert.ok(!disk.includes(t), 'target token in DB'); assert.ok(!S.backend!.log().includes(t)); }
  assert.ok(!disk.includes(S.agentToken.split('.')[2]!), 'raw agent secret must not be in the DB');
});

test('revoked agent: CLI gets a clear authentication failure (exit 4) and is not retried', async () => {
  const t0 = Date.now();
  const r = await fetch(S.backendUrl + `/api/v1/agents/${S.agentId}/revoke`, { method: 'POST', headers: { cookie: S.cookie, 'x-fieldfence-csrf': '1', 'content-type': 'application/json' }, body: '{}' }); assert.equal(r.status, 200);
  const run = S.agent('e2e-revoked'); assert.equal(run.code, 4, run.out); assert.match(run.out, /SUBMISSION FAILED \(AUTH/i);
  assert.ok(Date.now() - t0 < 30000);
  assert.equal((await S.api('/agents')).items.find((a: any) => a.id === S.agentId).status, 'REVOKED');
});
