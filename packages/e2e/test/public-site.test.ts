// E2E over real HTTP against the REAL backend process (src/server.ts) serving the BUILT dashboard.
// Covers: public landing + /demo reachable without login, full 7-stage demo with real agent verdicts,
// reset/replay, admin API still protected, console login still required.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PKG, Stack } from './harness';

const DIST = join(PKG('dashboard'), 'dist');
const stacks: Stack[] = [];
after(async () => { for (const s of stacks) await s.stopAll(); });
const H = { 'content-type': 'application/json', 'x-fieldfence-csrf': '1' };

test('PUBLIC SITE: no-login landing and demo, real 7-stage lifecycle, replay, admin stays protected', { skip: existsSync(join(DIST, 'index.html')) ? false : 'dashboard not built (run npm run build first)' }, async () => {
  const origin = (p: number) => `http://127.0.0.1:${p}`;
  const S = new Stack({ staticDir: DIST }); stacks.push(S); await S.init();
  S.opts.allowedOrigins = origin(S.backendPort); // Origin check for POST
  await S.startBackend();
  const B = S.backendUrl; const post = (p: string) => fetch(B + p, { method: 'POST', headers: { ...H, origin: B } });

  // 1. public pages, no cookie, no login
  for (const p of ['/', '/demo']) { const r = await fetch(B + p); assert.equal(r.status, 200); assert.match(await r.text(), /<div id="root">/); assert.equal(r.headers.get('set-cookie'), null); }
  assert.equal((await fetch(B + '/api/public/v1/status')).status, 200);

  // 2. protected surfaces unchanged
  for (const p of ['/api/v1/overview', '/api/v1/findings', '/api/v1/agents', '/api/v1/auth/me']) assert.equal((await fetch(B + p)).status, 401, p);
  assert.equal((await fetch(B + '/api/agent/v1/runs', { method: 'POST', headers: H, body: '{}' })).status, 401);

  // 3. full lifecycle: real agent + real frozen engine inside an isolated per-run target
  const start = await post('/api/public/v1/demo/runs'); assert.ok(start.status === 200 || start.status === 201, "start status " + start.status);
  const id = (await start.json() as any).run.id; assert.match(id, /^dm_[0-9a-f]{16}$/);
  const stages: any[] = [];
  for (let i = 0; i < 7; i++) { const r = await post(`/api/public/v1/demo/runs/${id}/advance`); assert.equal(r.status, 200, `stage ${i}`); stages.push((await r.json() as any).stage); }
  assert.deepEqual(stages.map((s) => s.id), ['baseline', 'change', 'evaluate', 'finding', 'gate_fail', 'fix', 'recheck']);
  assert.equal(stages[0].exit_code, 0); assert.equal(stages[0].counts.PASS, 13);
  assert.equal(stages[2].exit_code, 1); assert.equal(stages[2].counts.CONFIRMED_BOPLA, 1);
  assert.equal(stages[3].findings[0].property_path, 'risk_flag');
  assert.equal(stages[4].status, 'failed'); assert.equal(stages[6].exit_code, 0); assert.equal(stages[6].counts.PASS, 13);
  assert.equal((await post(`/api/public/v1/demo/runs/${id}/advance`)).status, 409, 'finished run cannot advance');

  // 4. replay on a fresh run gives identical verdicts; the old run can be reset
  assert.equal((await post(`/api/public/v1/demo/runs/${id}/reset`)).status, 200);
  const id2 = (await (await post('/api/public/v1/demo/runs')).json() as any).run.id; assert.notEqual(id2, id);
  const first = await (await post(`/api/public/v1/demo/runs/${id2}/advance`)).json() as any; assert.equal(first.stage.counts.PASS, 13);

  // 5. demo did not touch production data (needs login to read; use real session)
  await S.login(); const ov = await S.api('/overview?mode=all'); assert.equal(ov.totals.executions, 0, 'public demo never writes to the main database');

  // 6. console still serves the SPA but its API needs a session
  assert.equal((await fetch(B + '/console/')).status, 200);
  assert.equal((await fetch(B + '/api/v1/auth/login', { method: 'POST', headers: { ...H, origin: B }, body: JSON.stringify({ username: 'admin', password: 'wrong-password-123' }) })).status, 401);
});
