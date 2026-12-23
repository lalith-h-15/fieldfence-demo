import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BREACH, CLEAN, DRIFT, buildSubmission, get, login, startBackend, submit } from './fixtures';
import type { TestBackend } from './fixtures';

const ok = async (bb: TestBackend, sub: Awaited<ReturnType<typeof buildSubmission>>) => { const r = await submit(bb, sub); assert.ok([200, 201].includes(r.status), 'submit failed: ' + JSON.stringify(r.body)); await new Promise((x) => setTimeout(x, 15)); return r; };
let b: TestBackend; let h: Record<string, string>;
const api = (p: string) => get(b.url, '/api/v1' + p, h);
before(async () => { b = await startBackend(); h = (await login(b)).headers; });
after(async () => { await b.stop(); });

test('empty database: every read endpoint returns well-formed empty data (no errors, no invented numbers)', async () => {
  const o = (await api('/overview')).body;
  assert.equal(o.totals.executions, 0); assert.equal(o.findings.confirmed_security_active, 0); assert.equal(o.latest_run, null); assert.deepEqual(o.recent_runs, []);
  for (const p of ['/findings', '/executions']) { const r = (await api(p)).body; assert.deepEqual(r.items, []); assert.equal(r.total, 0); }
  assert.deepEqual((await api('/runs')).body.items ?? (await api('/runs')).body, (await api('/runs')).body.items ?? []);
  assert.equal((await api('/findings/12345')).status, 404);
  assert.equal((await api('/executions/ex_00000000000000000000000000000000')).status, 404);
});

test('a breach then a clean re-run: the finding turns RESOLVED, history is kept, overview counts follow', async () => {
  await ok(b, await buildSubmission('q-breach', BREACH));
  let o = (await api('/overview')).body;
  assert.equal(o.findings.confirmed_security_active, 1); assert.equal(o.verdicts.CONFIRMED_BOPLA, 1);
  const active = (await api('/findings?status=active')).body;
  assert.equal(active.total, 1); assert.equal(active.items[0].class, 'CONFIRMED_BOPLA');

  await ok(b, await buildSubmission('q-clean', CLEAN));
  o = (await api('/overview')).body;
  assert.equal(o.findings.confirmed_security_active, 0, 'fixed → no longer active');
  assert.equal(o.findings.confirmed_security_all_time, 1, 'but never erased');
  assert.equal((await api('/findings?status=active')).body.total, 0);
  const resolved = (await api('/findings?status=resolved')).body; assert.equal(resolved.total, 1);
  assert.equal(resolved.items[0].active, false);
});

test('drift is its own category and is never counted as a confirmed security finding', async () => {
  await ok(b, await buildSubmission('q-drift', DRIFT));
  const o = (await api('/overview')).body;
  assert.equal(o.findings.unreviewed_drift_active, 1); assert.equal(o.findings.confirmed_security_active, 0);
  const d = (await api('/findings?category=DRIFT')).body; assert.equal(d.total, 1); assert.equal(d.items[0].severity, 'REVIEW');
  assert.equal((await api('/findings?category=SECURITY&status=active')).body.total, 0);
});

test('filters: class, severity, identity, q, view, pagination and sorting behave and validate', async () => {
  await ok(b, await buildSubmission('q-breach-2', BREACH));
  assert.equal((await api('/findings?class=CONFIRMED_BOPLA')).body.total >= 1, true);
  assert.equal((await api('/findings?class=UNREVIEWED_DRIFT')).body.items.every((f: any) => f.class === 'UNREVIEWED_DRIFT'), true);
  assert.equal((await api('/findings?severity=HIGH')).body.items.every((f: any) => f.severity === 'HIGH'), true);
  assert.equal((await api('/findings?identity=s101')).body.items.every((f: any) => f.identity === 's101'), true);
  assert.equal((await api('/findings?q=risk_flag')).body.items.every((f: any) => /risk_flag/.test(f.property_path + f.explanation)), true);
  const all = (await api('/findings?view=all')).body, latest = (await api('/findings?view=latest')).body;
  assert.ok(all.total >= latest.total);
  const p1 = (await api('/findings?limit=1&offset=0&view=all')).body, p2 = (await api('/findings?limit=1&offset=1&view=all')).body;
  assert.equal(p1.items.length, 1); assert.notEqual(p1.items[0].id, p2.items[0].id); assert.equal(p1.total, all.total);
  const asc = (await api('/findings?sort=created_at&dir=asc&view=all')).body.items.map((f: any) => f.id);
  assert.deepEqual(asc, [...asc].sort((x: number, y: number) => x - y));
  assert.equal((await api('/findings?limit=999999')).status, 200, 'oversized limits are clamped, not errors');
  assert.ok((await api('/findings?limit=999999&view=all')).body.items.length <= 500);
});

test('finding detail carries evidence fingerprints but never values; execution detail lists its findings', async () => {
  const f = (await api('/findings?class=CONFIRMED_BOPLA&view=all')).body.items[0];
  const d = (await api(`/findings/${f.id}`)).body;
  assert.ok(d.evidence); assert.ok(!JSON.stringify(d).includes('SECRET-SENTINEL-77'));
  const ex = (await api(`/executions/${f.execution_id}`)).body;
  assert.ok(ex.findings.some((x: any) => x.id === f.id)); assert.ok(!JSON.stringify(ex).includes('SECRET-SENTINEL-77'));
});

test('mode filter: benchmark runs are excluded from the default view and visible with mode=benchmark/all', async () => {
  const before = (await api('/overview')).body.totals.executions;
  await ok(b, await buildSubmission('q-bench', BREACH, { mode: 'benchmark' }));
  assert.equal((await api('/overview')).body.totals.executions, before, 'default mode = run only');
  assert.equal((await api('/overview?mode=benchmark')).body.totals.executions, 1);
  assert.equal((await api('/overview?mode=all')).body.totals.executions, before + 1);
  assert.ok((await api('/findings?mode=benchmark&view=all')).body.items.every((f: any) => f.mode === 'benchmark'));
});

test('targets: health is derived from the latest run; agents list never exposes secrets', async () => {
  const t = (await api('/targets')).body; const list = t.items ?? t;
  assert.ok(Array.isArray(list)); assert.ok(list.length >= 1); assert.ok(['REACHABLE', 'DEGRADED', 'UNREACHABLE'].includes(list[0].health));
  const a = (await api('/agents')).body; const items = a.items ?? a;
  assert.ok(items.length >= 1); assert.ok(!JSON.stringify(items).match(/token_hash|ffa\./));
  assert.ok((await api('/system')).body.sse);
});

test('execution list filters by verdict/identity and rejects non-whitelisted sort columns safely', async () => {
  assert.ok((await api('/executions?verdict=PASS')).body.items.every((e: any) => e.verdict === 'PASS'));
  assert.equal((await api('/executions?sort=nonsense;DROP TABLE x&mode=all')).status, 200);
});
