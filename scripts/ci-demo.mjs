#!/usr/bin/env node
// Local rehearsal of the GitHub Action: runs the SAME agent command the workflow runs, against the demo API, twice:
//   1. "main" branch  -> clean               -> expected exit 0 (green)
//   2. "PR" that makes the API return a BLOCKED field (a reviewer blocked grade_explanation in the Review queue) -> expected exit 1 (red)
// It is NOT a GitHub run and proves nothing about GitHub's runners; it shows the exact gate behaviour for a screen recording.
// Then the loop is closed two ways: ③ the developer removes the field (green), ④ the reviewer instead decides Allow in the Review queue (green).
// The developer's change is applied with dev-change.js and ALWAYS reverted.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const C = process.stdout.isTTY && !process.env.NO_COLOR ? { g: '\x1b[32m', r: '\x1b[31m', b: '\x1b[1m', d: '\x1b[2m', x: '\x1b[0m' } : { g: '', r: '', b: '', d: '', x: '' };
const tok = () => randomBytes(24).toString('hex');
const env = { ...process.env, NODE_NO_WARNINGS: '1', TARGET_TOKEN_S101: tok(), TARGET_TOKEN_FACULTY_A: tok(), TARGET_TOKEN_FACULTY_B: tok(), TARGET_TOKEN_ADMIN1: tok() };
const dir = mkdtempSync(join(tmpdir(), 'ff-ci-')); const port = String(4300 + Math.floor(Math.random() * 400));
const devChange = (...a) => spawnSync(NODE, [join(ROOT, 'packages/target-api/scripts/dev-change.js'), ...a], { encoding: 'utf-8' });
let target = null;
async function startTarget() {
  if (target) { target.kill('SIGTERM'); await sleep(400); }
  target = spawn(NODE, ['--import', 'tsx', 'src/server.ts'], { cwd: join(ROOT, 'packages/target-api'), env: { ...env, TARGET_PORT: port, TARGET_HOST: '127.0.0.1', TARGET_MODE: 'demo', TARGET_ENV_FILE: '/nonexistent' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/__meta`)).ok) return; } catch {} await sleep(250); }
  throw new Error('target did not start');
}
const cfg = JSON.parse((await import('node:fs')).readFileSync(join(ROOT, 'ci/agent.config.json'), 'utf-8')); cfg.target.base_url = `http://127.0.0.1:${port}`; cfg.policy_file = join(ROOT, 'demo/policy.json');
writeFileSync(join(dir, 'agent.config.json'), JSON.stringify(cfg, null, 2));
// What the reviewer decided in the Review queue (Block), exported and committed as ci/fieldfence.overrides.json in the PR's base branch.
const overrides = join(dir, 'fieldfence.overrides.json');
writeFileSync(overrides, JSON.stringify({ revision: 1, generated_at: new Date().toISOString(), decision_count: 1, rules: { 's101|/api/students/101/marks': { allow: [], deny: ['grade_explanation'] } } }));

function gate(label) {
  console.log(`${C.d}$ fieldfence-agent run --config agent.config.json --policy-overrides fieldfence.overrides.json${C.x}`);
  const r = spawnSync(NODE, ['--import', 'tsx', 'src/cli.ts', 'run', '--config', join(dir, 'agent.config.json'), '--policy-overrides', overrides, '--run-label', label], { cwd: join(ROOT, 'packages/agent'), env, encoding: 'utf-8' });
  const lines = ((r.stdout ?? '') + (r.stderr ?? '')).split('\n').filter((l) => /FAIL|BREACH|BOPLA|DRIFT|run run_|exit|✗|denied/i.test(l));
  for (const l of lines.slice(0, 8)) console.log('  ' + l.replace(/\s+/g, ' ').trim());
  return r.status;
}
const results = [];
try {
  console.log(`\n${C.b}fieldfence / authorization-check${C.x}  (local rehearsal of .github/workflows/fieldfence.yml)\n`);
  devChange('reset'); await startTarget();
  console.log(`${C.b}① push to main — API unchanged${C.x}`);
  let c = gate('main'); results.push(c);
  console.log(c === 0 ? `  ${C.g}✔ fieldfence — exit 0 — check passed${C.x}\n` : `  ${C.r}✘ unexpected exit ${c}${C.x}\n`);

  console.log(`${C.b}② pull request #42 — "return grade explanation to students" adds one line to the serializer${C.x}`);
  devChange('add', 'grade_explanation'); await startTarget();
  c = gate('pr-42'); results.push(c);
  console.log(c === 1 ? `  ${C.r}✘ fieldfence — exit 1 — BLOCKED field grade_explanation is exposed to student s101. Merge blocked.${C.x}\n` : `  unexpected exit ${c}\n`);

  console.log(`${C.b}③ fix path — the developer removes the field from the serializer${C.x}`);
  devChange('reset'); await startTarget();
  c = gate('pr-42-fixed'); results.push(c);
  console.log(c === 0 ? `  ${C.g}✔ fieldfence — exit 0 — check passed, merge unblocked${C.x}\n` : `  ${C.r}✘ unexpected exit ${c}${C.x}\n`);

  console.log(`${C.b}④ decision path — field is back, but the reviewer decides ALLOW in the Review queue (exported overrides updated)${C.x}`);
  devChange('add', 'grade_explanation'); await startTarget();
  writeFileSync(overrides, JSON.stringify({ revision: 1, generated_at: new Date().toISOString(), decision_count: 2, rules: { 's101|/api/students/101/marks': { allow: ['grade_explanation'], deny: [] } } }));
  c = gate('pr-43-allowed'); results.push(c);
  console.log(c === 0 ? `  ${C.g}✔ fieldfence — exit 0 — field explicitly allowed by a recorded decision${C.x}\n` : `  ${C.r}✘ unexpected exit ${c}${C.x}\n`);
} finally { devChange('reset'); target?.kill('SIGTERM'); rmSync(dir, { recursive: true, force: true }); }
const ok = results.length === 4 && results[0] === 0 && results[1] === 1 && results[2] === 0 && results[3] === 0;
console.log(ok ? `${C.b}gate behaves as designed: green (0) → red (1) → fixed (0) → allowed (0)${C.x}` : `${C.r}gate did NOT behave as designed: ${JSON.stringify(results)}${C.x}`);
console.log(`${C.d}Local simulation only — not executed on GitHub Actions.${C.x}`);
process.exit(ok ? 0 : 1);
