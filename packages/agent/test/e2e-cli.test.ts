// REAL processes only: the CLI is spawned as a child process, the target API is spawned as a child process,
// the developer's change is made with the real dev-change script, and the stub backend is a real HTTP server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunSubmissionSchema } from '@fieldfence/contract';
import type { RunSubmission } from '@fieldfence/contract';
import { json, startServer } from './helpers';

const agentPkg = join(__dirname, '..');
const targetPkg = join(agentPkg, '..', 'target-api');
const repo = join(agentPkg, '..', '..');
const tok = () => randomBytes(20).toString('hex');
const TARGET_ENV = { TARGET_TOKEN_S101: tok(), TARGET_TOKEN_FACULTY_A: tok(), TARGET_TOKEN_FACULTY_B: tok(), TARGET_TOKEN_ADMIN1: tok() };
const AGENT_TOKEN = 'agent-' + tok();
const EVIDENCE_KEY = 'evidence-key-' + tok();
const work = mkdtempSync(join(tmpdir(), 'ff-e2e-'));

const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
const devChange = (...a: string[]) => spawnSync(process.execPath, [join(targetPkg, 'scripts', 'dev-change.js'), ...a], { encoding: 'utf-8' });

const children: ChildProcess[] = [];
async function bootTarget(script: string, env: Record<string, string>): Promise<ChildProcess> {
  const c = spawn(process.execPath, ['--import', 'tsx', script], { cwd: targetPkg, env: { ...process.env, ...TARGET_ENV, ...env } });
  children.push(c);
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error('target did not start')), 20000);
    let n = 0; const want = script.includes('bench') ? 2 : 1;
    c.stdout!.on('data', (d: Buffer) => { n += (d.toString().match(/listening/g) ?? []).length; if (n >= want) { clearTimeout(t); res(); } });
    c.on('exit', (code) => { clearTimeout(t); rej(new Error(`target exited early (${code})`)); });
  });
  return c;
}
const stopTarget = (c: ChildProcess) => new Promise<void>((res) => { if (c.exitCode !== null || c.signalCode !== null) return res(); c.once('exit', () => res()); c.kill('SIGTERM'); });

interface Cli { code: number; stdout: string; stderr: string }
/** ASYNC spawn: in-process stub servers must keep serving while the CLI runs (spawnSync would block them). */
function cli(args: string[], env: Record<string, string> = {}, inheritSecrets = true): Promise<Cli> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: agentPkg,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...(inheritSecrets ? { ...TARGET_ENV, FIELDFENCE_EVIDENCE_KEY: EVIDENCE_KEY } : {}), ...env },
    });
    let stdout = ''; let stderr = '';
    c.stdout.on('data', (d: Buffer) => (stdout += d)); c.stderr.on('data', (d: Buffer) => (stderr += d));
    const t = setTimeout(() => c.kill('SIGKILL'), 60000);
    c.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}

function demoConfig(port: number, backendUrl?: string): string {
  const c = JSON.parse(readFileSync(join(repo, 'demo', 'agent.config.json'), 'utf-8'));
  c.target.base_url = `http://127.0.0.1:${port}`;
  c.policy_file = join(repo, 'demo', 'policy.json');
  if (backendUrl) c.backend = { url: backendUrl };
  const f = join(work, `agent.${port}.json`); writeFileSync(f, JSON.stringify(c)); return f;
}
const readRun = (f: string) => JSON.parse(readFileSync(f, 'utf-8')) as RunSubmission;
const by = (s: RunSubmission, id: string) => s.results.find((r) => r.external_ref === id || r.path === id)!;

after(async () => { for (const c of children) await stopTarget(c); devChange('reset'); });

test('E2E DEMO STORY: clean -> risk_flag breach -> grade_explanation drift -> reset (real CLI, real API, real edits)', async () => {
  assert.equal(devChange('reset').status, 0);
  const port = await freePort();
  const cfg = demoConfig(port);
  const out = (n: string) => join(work, `${port}.${n}.json`);
  const base = (n: string, extra: string[] = []) => cli(['run', '--config', cfg, '--run-label', n, '--out', out(n), ...extra]);
  const idOf = (r: RunSubmission, key: string) => r.results.find((x) => x.endpoint_id === key)!;

  // 1. clean
  let t = await bootTarget('src/server.ts', { TARGET_PORT: String(port), TARGET_MODE: 'demo' });
  let r1 = await base('clean');
  assert.equal(r1.code, 0, r1.stdout + r1.stderr);
  const clean = readRun(out('clean'));
  assert.ok(RunSubmissionSchema.safeParse(clean).success, 'real CLI output must satisfy the wire contract');
  assert.ok(clean.results.every((x) => x.verdict === 'PASS'), clean.results.map((x) => `${x.external_ref}:${x.verdict}`).join(' '));
  assert.equal(clean.results.length, 13);
  await stopTarget(t);

  // 2. developer adds risk_flag to the serializer, API restarts, SAME request
  assert.equal(devChange('add', 'risk_flag').status, 0);
  t = await bootTarget('src/server.ts', { TARGET_PORT: String(port), TARGET_MODE: 'demo' });
  const r2 = await base('regress');
  assert.equal(r2.code, 1, r2.stdout + r2.stderr);
  const regress = readRun(out('regress'));
  const self = idOf(regress, 'student-self');
  assert.equal(self.verdict, 'CONFIRMED_BOPLA');
  assert.deepEqual(self.bopla.breaches, ['risk_flag']);
  const obs = self.bopla.observations.find((o) => o.property_path === 'risk_flag')!;
  assert.deepEqual([obs.policy_state, obs.presence, obs.decision], ['EXPLICITLY_DENIED', 'PRESENT', 'ALERT_BREACH']);
  // 7. faculty is ALLOWED risk_flag => no finding
  const fac = idOf(regress, 'faculty-student');
  assert.equal(fac.verdict, 'PASS'); assert.deepEqual(fac.bopla.breaches, []);
  assert.ok(fac.bopla.observations.some((o) => o.property_path === 'risk_flag' && o.decision === 'PASS_ALLOWED'), 'faculty receives the allowed property and it is recorded as allowed');
  // minimal evidence, no values
  assert.ok(!JSON.stringify(regress).includes('"risk_flag":'), 'no raw JSON body of the leak');
  assert.equal(regress.results.filter((x) => x.verdict === 'CONFIRMED_BOPLA').length, 1);
  // same label => same ids; different label => different run
  assert.equal(regress.run.run_id, readRun(out('regress')).run.run_id);
  assert.notEqual(regress.run.run_id, clean.run.run_id);
  await stopTarget(t);

  // 6. grade_explanation => UNREVIEWED drift: exit 0 by default, exit 1 with --fail-on-drift
  assert.equal(devChange('reset').status, 0);
  assert.equal(devChange('add', 'grade_explanation').status, 0);
  t = await bootTarget('src/server.ts', { TARGET_PORT: String(port), TARGET_MODE: 'demo' });
  const r3 = await base('drift');
  assert.equal(r3.code, 0, r3.stdout + r3.stderr);
  const drift = readRun(out('drift'));
  const marks = idOf(drift, 'student-marks');
  assert.equal(marks.verdict, 'DRIFT');
  assert.deepEqual(marks.bopla.breaches, []);
  assert.deepEqual(marks.bopla.drift, ['grade_explanation']);
  const dobs = marks.bopla.observations.find((o) => o.property_path === 'grade_explanation')!;
  assert.deepEqual([dobs.policy_state, dobs.decision], ['UNREVIEWED', 'ALERT_DRIFT']);
  assert.match(r3.stdout, /DRIFT/);
  const r4 = await base('drift-strict', ['--fail-on-drift']);
  assert.equal(r4.code, 1, 'drift must fail the build when asked to');
  await stopTarget(t);

  // reset => clean again
  assert.equal(devChange('reset').status, 0);
  t = await bootTarget('src/server.ts', { TARGET_PORT: String(port), TARGET_MODE: 'demo' });
  assert.equal((await base('clean-again')).code, 0);
  await stopTarget(t);
});

test('E2E: unreachable target => exit 3 and every result is operational, never PASS', async () => {
  const port = await freePort();
  const r = await cli(['run', '--config', demoConfig(port), '--run-label', 'down', '--out', join(work, 'down.json')]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  const sub = readRun(join(work, 'down.json'));
  assert.ok(sub.results.every((x) => x.verdict === 'OPERATIONAL_ERROR' && x.operational_error?.code === 'CONNECTION_REFUSED'));
  assert.ok(!sub.results.some((x) => x.verdict === 'PASS'));
});

test('E2E BENCHMARK: all 62 manifest executions over real HTTP match; frozen metrics reproduced; exit 0', async () => {
  const [p1, p2] = [await freePort(), await freePort()];
  const t = await bootTarget('src/bench-server.ts', { TARGET_BENCH_V1_PORT: String(p1), TARGET_BENCH_V2_PORT: String(p2) });
  try {
    const f = join(work, 'bench.json');
    const r = await cli(['benchmark', '--target-v1', `http://127.0.0.1:${p1}`, '--target-v2', `http://127.0.0.1:${p2}`, '--run-label', 'bench', '--out', f]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /62\/62 executions matched/);
    assert.match(r.stdout, /TP=17 FP=0 FN=0 TN=25 drift=1 excluded=1/);
    assert.match(r.stdout, /44 property records/);
    const sub = readRun(f);
    assert.equal(sub.results.length, 62);
    assert.ok(RunSubmissionSchema.safeParse(sub).success);
    assert.equal(sub.run.mode, 'benchmark');
    assert.equal(new Set(sub.results.map((x) => x.execution_id)).size, 62, 'unique execution ids');
    assert.ok(sub.results.some((x) => x.verdict === 'CONFIRMED_BOPLA'), 'seeded leaks are detected from real responses');
    assert.ok(sub.results.some((x) => x.verdict === 'BFLA_VIOLATION'), 'seeded F01 BFLA');
    assert.ok(sub.results.some((x) => x.verdict === 'BOLA_VIOLATION'), 'seeded O01/O02 BOLA');
    // rerun is reproducible
    const f2 = join(work, 'bench2.json');
    assert.equal((await cli(['benchmark', '--target-v1', `http://127.0.0.1:${p1}`, '--target-v2', `http://127.0.0.1:${p2}`, '--run-label', 'bench', '--out', f2])).code, 0);
    const sub2 = readRun(f2);
    assert.deepEqual(sub2.results.map((x) => x.execution_id), sub.results.map((x) => x.execution_id));
    assert.deepEqual(sub2.results.map((x) => x.evidence), sub.results.map((x) => x.evidence), 'keyed fingerprints are stable under the same evidence key');
  } finally { await stopTarget(t); }
});

test('E2E --submit: sends a valid run to a stub backend with the agent token only; failure => exit 4 with the result still on disk', async () => {
  const port = await freePort();
  const t = await bootTarget('src/server.ts', { TARGET_PORT: String(port), TARGET_MODE: 'demo' });
  const got: { auth?: string; idem?: string; body: string; headers: string }[] = [];
  const be = await startServer((req, res) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => { got.push({ auth: req.headers.authorization, idem: req.headers['idempotency-key'] as string, body: d, headers: JSON.stringify(req.headers) }); json(res, 201, { ok: true }); }); });
  try {
    devChange('reset');
    const cfg = demoConfig(port, be.url);
    const out = join(work, 'sub.json');
    const r = await cli(['run', '--config', cfg, '--run-label', 'sub', '--out', out, '--submit'], { FIELDFENCE_AGENT_TOKEN: AGENT_TOKEN });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(got.length, 1);
    assert.equal(got[0]!.auth, `Bearer ${AGENT_TOKEN}`);
    const sent = JSON.parse(got[0]!.body) as RunSubmission;
    assert.equal(got[0]!.idem, sent.run.run_id);
    assert.ok(RunSubmissionSchema.safeParse(sent).success);
    for (const v of Object.values(TARGET_ENV)) assert.ok(!got[0]!.body.includes(v) && !got[0]!.headers.includes(v), 'target token must not reach backend (body or headers)');
    assert.ok(!r.stdout.includes(AGENT_TOKEN) && !r.stderr.includes(AGENT_TOKEN));

    // backend down => exit 4, but results were still written
    const dead = await freePort();
    const out2 = join(work, 'sub2.json');
    const r2 = await cli(['run', '--config', demoConfig(port, `http://127.0.0.1:${dead}`), '--run-label', 'sub2', '--out', out2, '--submit'], { FIELDFENCE_AGENT_TOKEN: AGENT_TOKEN });
    assert.equal(r2.code, 4, r2.stdout + r2.stderr);
    assert.match(r2.stderr, /SUBMISSION FAILED/);
    assert.equal(readRun(out2).results.length, 13, 'local result is preserved when submission fails');

    // backend rejects credentials => exit 4, not retried forever
    const bad = await startServer((_q, res) => json(res, 401, {}));
    try {
      const r3 = await cli(['run', '--config', demoConfig(port, bad.url), '--run-label', 'sub3', '--submit'], { FIELDFENCE_AGENT_TOKEN: AGENT_TOKEN });
      assert.equal(r3.code, 4); assert.match(r3.stderr, /AUTH_REJECTED/); assert.equal(bad.requests.length, 1);
    } finally { await bad.close(); }
  } finally { await be.close(); await stopTarget(t); }
});

test('E2E CLI usage and config errors exit 2 and make NO request', async () => {
  const probe = await startServer((_q, res) => json(res, 200, {}));
  try {
    const cfgBad = join(work, 'bad.json');
    const c = JSON.parse(readFileSync(join(repo, 'demo', 'agent.config.json'), 'utf-8')); c.target.base_url = probe.url; c.policy_file = join(repo, 'demo', 'policy.json');
    const cases: [string, string[], Record<string, string>?, boolean?][] = [
      ['no args', []],
      ['unknown command', ['frobnicate']],
      ['missing --config', ['run']],
      ['unknown flag', ['run', '--config', 'x', '--nope']],
      ['missing config file', ['run', '--config', join(work, 'does-not-exist.json')]],
      ['bad run label', ['run', '--config', cfgBad, '--run-label', 'bad label!']],
      ['benchmark without targets', ['benchmark']],
    ];
    writeFileSync(cfgBad, JSON.stringify(c));
    for (const [name, args, env, secrets] of cases) {
      const r = await cli(args, env ?? {}, secrets ?? true);
      assert.equal(r.code, 2, `${name}: ${r.stdout}${r.stderr}`);
    }
    // missing token env var => 2, no request
    const noTok = await cli(['run', '--config', cfgBad, '--run-label', 'x'], {}, false);
    assert.equal(noTok.code, 2, noTok.stderr);
    assert.match(noTok.stderr, /TARGET_TOKEN_/);
    // --submit without agent token => 2
    const noAgent = await cli(['run', '--config', cfgBad, '--run-label', 'x', '--submit']);
    assert.equal(noAgent.code, 2, noAgent.stderr);
    // a config that embeds a token literal => 2
    c.identities.s101.token = 'literal-secret-token-1234567890'; const cfgLit = join(work, 'lit.json'); writeFileSync(cfgLit, JSON.stringify(c));
    assert.equal((await cli(['run', '--config', cfgLit])).code, 2);
    assert.equal(probe.requests.length, 0, 'no network request may be made on a usage/config error');
    // secrets never echoed
    assert.ok(!noAgent.stderr.includes(Object.values(TARGET_ENV)[0]!));
  } finally { await probe.close(); }
});

test('E2E: tokens never appear in CLI output or in the written result file', async () => {
  const port = await freePort();
  const t = await bootTarget('src/server.ts', { TARGET_PORT: String(port), TARGET_MODE: 'demo' });
  try {
    devChange('add', 'risk_flag'); // not live in this process (already booted clean); still a valid run
    const out = join(work, 'secret-scan.json');
    const r = await cli(['run', '--config', demoConfig(port), '--run-label', 'scan', '--out', out, '--json']);
    const hay = r.stdout + r.stderr + readFileSync(out, 'utf-8');
    for (const v of [...Object.values(TARGET_ENV), EVIDENCE_KEY]) assert.ok(!hay.includes(v), 'secret leaked into output');
  } finally { devChange('reset'); await stopTarget(t); }
});
