import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { PKG, Stack, SseClient, freePort, lanAddress, runCli, start, waitHttp } from './harness';

const stacks: Stack[] = [];
after(async () => { for (const s of stacks) await s.stopAll(); });
const DIST = join(PKG('dashboard'), 'dist');

test('BENCHMARK: the real CLI replays the frozen 62-execution manifest against v1/v2 targets and the backend accepts every result', async () => {
  const S = new Stack(); stacks.push(S); await S.init(); await S.startBackend(); await S.login();
  const p1 = await freePort(), p2 = await freePort();
  const benchEnv = { ...S.targetTokens, TARGET_BENCH_V1_PORT: String(p1), TARGET_BENCH_V2_PORT: String(p2), TARGET_HOST: '127.0.0.1' };
  const bench = start(PKG('target-api'), 'src/bench-server.ts', benchEnv); S.bench!.push(bench);
  await waitHttp(`http://127.0.0.1:${p1}/__meta`); await waitHttp(`http://127.0.0.1:${p2}/__meta`);
  const r = runCli(PKG('agent'), 'src/cli.ts', ['benchmark', '--target-v1', `http://127.0.0.1:${p1}`, '--target-v2', `http://127.0.0.1:${p2}`, '--submit', '--backend-url', S.backendUrl, '--run-label', 'e2e-bench'], S.agentEnv());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /62\/62 executions matched/); assert.match(r.out, /precision=1 recall=1/); assert.match(r.out, /submitted benchmark run/);
  const all = await S.api('/overview?mode=all'); assert.equal(all.totals.executions, 62);
  const def = await S.api('/overview'); assert.equal(def.totals.executions, 0, 'benchmark data never pollutes the live-run view');
  const bm = await S.api('/overview?mode=benchmark'); assert.ok(bm.findings.confirmed_security_active > 0);
  const f = await S.api('/findings?mode=benchmark&view=all&limit=200&status=all');
  assert.ok(f.items.every((x: any) => x.mode === 'benchmark'));
  const classes = new Set(f.items.map((x: any) => x.class)); for (const c of ['CONFIRMED_BOPLA', 'BFLA_VIOLATION', 'BOLA_VIOLATION', 'UNREVIEWED_DRIFT']) assert.ok(classes.has(c), c + ' missing');
  assert.ok(f.items.filter((x: any) => x.category === 'DRIFT').every((x: any) => x.class === 'UNREVIEWED_DRIFT' && x.severity === 'REVIEW'));
});

const lan = lanAddress();
test('TWO-COMPUTER SIMULATION (separate processes on a non-loopback address): explicit bind, CORS allow-list, auth stays on', { skip: lan ? false : 'no non-loopback network interface in this sandbox' }, async () => {
  const origin = `http://${lan}:5173`;
  const S = new Stack({ backendHost: lan!, targetHost: '127.0.0.1', allowedOrigins: origin, staticDir: existsSync(DIST) ? DIST : undefined }); stacks.push(S);
  await S.init(); await S.startTarget(); await S.startBackend(); await S.login();

  // 1. the backend listens ONLY on the address it was told to: loopback is refused
  await assert.rejects(fetch(`http://127.0.0.1:${S.backendPort}/healthz`), 'loopback must not answer when bound to the LAN address');
  assert.equal((await fetch(S.backendUrl + '/healthz')).status, 200);

  // 2. agent (the "other computer") submits over the LAN address with its own credential
  const r = S.agent('e2e-lan'); assert.equal(r.code, 0, r.out);
  assert.equal((await S.api('/overview')).totals.executions, 13);

  // 3. nothing is reachable without credentials over the network
  for (const p of ['/api/v1/overview', '/api/v1/findings', '/api/v1/events', '/api/v1/system']) assert.equal((await fetch(S.backendUrl + p)).status, 401, p);
  assert.equal((await fetch(S.backendUrl + '/api/agent/v1/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(S.backendUrl + '/api/agent/v1/ping', { headers: { authorization: 'Bearer ' + S.agentToken } })).status, 200);
  assert.equal((await fetch(S.backendUrl + '/api/v1/overview', { headers: { authorization: 'Bearer ' + S.agentToken } })).status, 401, 'agent credential is not a dashboard credential');

  // 4. CORS: only the configured dashboard origin gets credentialed access
  const ok = await fetch(S.backendUrl + '/api/v1/overview', { headers: { cookie: S.cookie, origin } });
  assert.equal(ok.headers.get('access-control-allow-origin'), origin); assert.equal(ok.headers.get('access-control-allow-credentials'), 'true');
  const bad = await fetch(S.backendUrl + '/api/v1/overview', { headers: { cookie: S.cookie, origin: 'http://evil.example' } });
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
  const csrf = await fetch(S.backendUrl + '/api/v1/agents', { method: 'POST', headers: { cookie: S.cookie, origin: 'http://evil.example', 'x-fieldfence-csrf': '1', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'evil-agent' }) });
  assert.equal(csrf.status, 403, 'state change from an untrusted origin is refused even with a valid cookie');

  // 5. live stream works over the LAN address too
  const c = new SseClient(S.backendUrl + '/api/v1/events', { cookie: S.cookie }); await c.connect(); await c.waitFor((e) => e.length > 0);
  assert.equal(S.agent('e2e-lan-2').code, 0); await c.waitFor((e) => e.some((x) => x.event === 'run.ingested')); c.close();

  // 6. the system page tells the operator the bind is network-reachable
  const sys = await S.api('/system'); assert.equal(sys.bind.loopback_only, false); assert.ok(sys.warnings.some((w: string) => /non-loopback/.test(w)));
  if (existsSync(DIST)) {
    const html = await fetch(S.backendUrl + '/'); assert.equal(html.status, 200); assert.match(html.headers.get('content-type')!, /text\/html/); assert.match(await html.text(), /<div id="root">/);
    assert.equal((await fetch(S.backendUrl + '/findings')).status, 200, 'SPA deep links work');
    assert.equal((await fetch(S.backendUrl + '/api/v1/nope')).status, 401);
  }
});

test('startup refuses an unsafe or malformed configuration (no silent insecure defaults)', async () => {
  const run = (env: Record<string, string>) => runCli(PKG('backend'), 'src/server.ts', [], { FIELDFENCE_DB_PATH: ':memory:', ...env }, 20000);
  for (const env of [{ FIELDFENCE_ADMIN_PASSWORD: 'short' }, { FIELDFENCE_ADMIN_PASSWORD: 'password1234' }, { FIELDFENCE_ALLOWED_ORIGINS: '*', FIELDFENCE_ADMIN_PASSWORD: randomBytes(12).toString('hex') }, { FIELDFENCE_PORT: 'abc' }] as Record<string, string>[]) {
    const r = run(env); assert.notEqual(r.code, 0, JSON.stringify(env)); assert.match(r.out, /Invalid configuration|FIELDFENCE_|config/i);
  }
});
