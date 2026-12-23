// The Milestone-8 story for the target alone, on a REAL OS process:
//   clean API -> developer edits the live serializer source -> restart -> same authenticated GET -> regression.
// Spawns `src/server.ts` as a child process. Always resets the live serializer afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateResponse } from '@fieldfence/engine';
import type { RolePolicy } from '@fieldfence/engine';

const pkg = join(__dirname, '..');
const policy = JSON.parse(readFileSync(join(pkg, '..', '..', 'demo', 'policy.json'), 'utf-8')).rules as Record<string, RolePolicy>;
const devChange = (...a: string[]) => spawnSync(process.execPath, [join(pkg, 'scripts', 'dev-change.js'), ...a], { encoding: 'utf-8' });
const tok = () => randomBytes(20).toString('hex');
const TOKENS = { TARGET_TOKEN_S101: tok(), TARGET_TOKEN_FACULTY_A: tok(), TARGET_TOKEN_FACULTY_B: tok(), TARGET_TOKEN_ADMIN1: tok() };

const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
let child: ChildProcess | null = null;

async function boot(port: number): Promise<void> {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: pkg, env: { ...process.env, ...TOKENS, TARGET_PORT: String(port), TARGET_HOST: '127.0.0.1', TARGET_MODE: 'demo' },
  });
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error('server did not start')), 20000);
    child!.stdout!.on('data', (d: Buffer) => { if (d.toString().includes('listening')) { clearTimeout(t); res(); } });
    child!.on('exit', (c) => { clearTimeout(t); rej(new Error(`server exited early (${c})`)); });
  });
}
async function stop(): Promise<void> {
  if (!child) return;
  const c = child; child = null;
  await new Promise<void>((res) => { c.once('exit', () => res()); c.kill('SIGTERM'); });
}
const call = async (port: number, path: string, tokenKey: keyof typeof TOKENS) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${TOKENS[tokenKey]}` } });
  const headers: Record<string, string> = {}; r.headers.forEach((v, k) => { headers[k] = v; });
  return { status: r.status, headers, body: await r.json() };
};
const meta = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/__meta`)).json()) as { version: string; added_fields: string[]; mode: string };

after(async () => { await stop(); devChange('reset'); });

test('REAL PROCESS: clean -> edit serializer source -> restart -> breach; second edit -> drift; reset -> clean', async () => {
  assert.equal(devChange('reset').status, 0);
  const port = await freePort();
  const studentKey = 's101|/api/students/101';

  // 1. clean build
  await boot(port);
  assert.deepEqual(await meta(port), { ...(await meta(port)), version: 'v1', added_fields: [], mode: 'demo' });
  let g = await call(port, '/api/students/101', 'TARGET_TOKEN_S101');
  assert.equal(g.status, 200);
  let r = evaluateResponse({ response: g, rolePolicy: policy[studentKey]! });
  assert.deepEqual([r.breaches, r.drift], [[], []]);

  // 2. developer edits the serializer SOURCE. A running process must NOT change behaviour yet.
  assert.equal(devChange('add', 'risk_flag').status, 0);
  g = await call(port, '/api/students/101', 'TARGET_TOKEN_S101');
  assert.equal((g.body as Record<string, unknown>).risk_flag, undefined, 'code is loaded at startup; no hot reload');

  // 3. restart: the same authenticated GET now returns the forbidden property
  await stop(); await boot(port);
  assert.deepEqual((await meta(port)).added_fields, ['risk_flag']);
  g = await call(port, '/api/students/101', 'TARGET_TOKEN_S101');
  assert.equal(g.status, 200);
  assert.equal((g.body as Record<string, unknown>).risk_flag, 'HIGH_ATTRITION_RISK');
  r = evaluateResponse({ response: g, rolePolicy: policy[studentKey]! });
  assert.deepEqual([r.outcome, r.breaches, r.drift], ['EVALUATED', ['risk_flag'], []]);

  // 4. faculty receives the same property: allowed, no finding
  const f = await call(port, '/api/students/101', 'TARGET_TOKEN_FACULTY_A');
  const rf = evaluateResponse({ response: f, rolePolicy: policy['faculty_a|/api/students/101']! });
  assert.equal((f.body as Record<string, unknown>).risk_flag, 'HIGH_ATTRITION_RISK');
  assert.deepEqual([rf.breaches, rf.drift], [[], []]);

  // 5. second edit: grade_explanation -> UNREVIEWED drift
  assert.equal(devChange('add', 'grade_explanation').status, 0);
  await stop(); await boot(port);
  assert.equal((await meta(port)).version, 'v2');
  const m = await call(port, '/api/students/101/marks', 'TARGET_TOKEN_S101');
  const rm = evaluateResponse({ response: m, rolePolicy: policy['s101|/api/students/101/marks']! });
  assert.deepEqual([rm.breaches, rm.drift, rm.drift_state], [[], ['grade_explanation'], 'ALERT_DRIFT']);

  // 6. reset restores the initial state
  assert.equal(devChange('reset').status, 0);
  await stop(); await boot(port);
  assert.equal((await meta(port)).version, 'v1');
  g = await call(port, '/api/students/101', 'TARGET_TOKEN_S101');
  r = evaluateResponse({ response: g, rolePolicy: policy[studentKey]! });
  assert.deepEqual([r.breaches, r.drift], [[], []]);
});

test('server refuses to start without strong tokens', async () => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: pkg, encoding: 'utf-8', timeout: 20000, env: { PATH: process.env.PATH, TARGET_PORT: '0', TARGET_ENV_FILE: '/nonexistent/.env' } }); // isolate from any local .env
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /missing or shorter than 24 chars/);
});
