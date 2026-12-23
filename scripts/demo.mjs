#!/usr/bin/env node
// FieldFence demo driver (cross-platform, no bash needed).  Run `node scripts/demo.mjs help`.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, watchFile, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => join(ROOT, 'packages', ...a);
const DEMO_DIR = join(ROOT, '.demo');
const AGENT_ENV = join(DEMO_DIR, 'agent.env');
const BACKEND_ENV = P('backend', '.env');
const TARGET_ENV = P('target-api', '.env');
const SERIALIZER = P('target-api', 'src', 'live', 'serializer.ts');
const NODE = process.execPath;
const tsx = (file, args = [], opts = {}) => spawn(NODE, ['--import', 'tsx', file, ...args], { stdio: 'inherit', ...opts });
const tsxSync = (cwd, file, args = [], env = {}) => spawnSync(NODE, ['--import', 'tsx', file, ...args], { cwd, encoding: 'utf-8', env: { ...process.env, NODE_NO_WARNINGS: '1', ...env } });
const die = (m, code = 2) => { console.error('error: ' + m); process.exit(code); };
const opt = (name, def) => { const i = process.argv.indexOf('--' + name); return i >= 0 ? process.argv[i + 1] : def; };
const flag = (name) => process.argv.includes('--' + name);
const readEnv = (f) => Object.fromEntries(readFileSync(f, 'utf-8').split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const lanIps = () => Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);

function ensureTargetEnv() { if (!existsSync(TARGET_ENV)) { const r = spawnSync(NODE, [P('target-api', 'scripts', 'gen-env.js')], { stdio: 'inherit' }); if (r.status) die('could not create target .env'); } }
function ensureDashboardBuilt(force) {
  if (!force && existsSync(P('dashboard', 'dist', 'index.html'))) return;
  console.log('building dashboard…'); const r = spawnSync('npm', ['run', 'build', '-w', '@fieldfence/dashboard'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' }); if (r.status) die('dashboard build failed', 3);
}

function cmdSetup() {
  ensureTargetEnv();
  const host = opt('host', '127.0.0.1');
  let adminPw = null;
  if (!existsSync(BACKEND_ENV)) {
    adminPw = randomBytes(18).toString('base64url');
    writeFileSync(BACKEND_ENV, ['# FieldFence backend configuration (never commit). See .env.example for every option.',
      `FIELDFENCE_HOST=${host}`, `FIELDFENCE_PORT=${opt('port', '4200')}`, 'FIELDFENCE_DB_PATH=./data/fieldfence.db', `FIELDFENCE_ALLOWED_ORIGINS=${opt('origins', '')}`,
      'FIELDFENCE_ADMIN_USERNAME=admin', `FIELDFENCE_ADMIN_PASSWORD=${adminPw}`, `FIELDFENCE_STATIC_DIR=${P('dashboard', 'dist')}`, ''].join('\n'), { mode: 0o600 });
    try { chmodSync(BACKEND_ENV, 0o600); } catch { /* windows */ }
  } else if (opt('host')) console.log(`note: ${BACKEND_ENV} already exists; edit FIELDFENCE_HOST there to change the bind address.`);
  ensureDashboardBuilt(flag('rebuild'));
  mkdirSync(DEMO_DIR, { recursive: true });
  const be = readEnv(BACKEND_ENV); const port = be.FIELDFENCE_PORT ?? '4200';
  if (!existsSync(AGENT_ENV)) {
    const r = tsxSync(P('backend'), 'src/cli-admin.ts', ['create-agent', 'demo-agent'], {});
    const m = /FIELDFENCE_AGENT_TOKEN=(ffa\.\S+)/.exec(r.stdout ?? ''); if (!m) die('could not create the demo agent:\n' + (r.stdout ?? '') + (r.stderr ?? ''), 3);
    writeAgentEnv({ token: m[1], backendUrl: `http://127.0.0.1:${port}` });
  }
  console.log('\nSetup complete.');
  if (adminPw) console.log(`\n  Dashboard login:   username  admin\n                     password  ${adminPw}\n  (saved in ${BACKEND_ENV}; shown here once)\n`);
  const bound = be.FIELDFENCE_HOST ?? host;
  console.log(`  Dashboard URL:     http://${bound === '0.0.0.0' ? '127.0.0.1' : bound}:${port}/`);
  if (bound !== '127.0.0.1') console.log(`  Backend is bound to ${bound} (network-reachable). Allow TCP ${port} in the firewall for the other computer only. LAN addresses here: ${lanIps().join(', ') || 'none found'}`);
  console.log('\nNext (single computer):  npm run demo:start   then, in another terminal:  npm run demo:agent -- clean');
}

function writeAgentEnv({ token, backendUrl, targetUrl }) {
  mkdirSync(DEMO_DIR, { recursive: true });
  const evidenceKey = existsSync(AGENT_ENV) ? readEnv(AGENT_ENV).FIELDFENCE_EVIDENCE_KEY : randomBytes(24).toString('hex');
  writeFileSync(AGENT_ENV, ['# FieldFence agent credentials for this computer (never commit).', `FIELDFENCE_AGENT_TOKEN=${token}`, `FIELDFENCE_EVIDENCE_KEY=${evidenceKey}`,
    `FIELDFENCE_BACKEND_URL=${backendUrl}`, `FIELDFENCE_TARGET_URL=${targetUrl ?? 'http://127.0.0.1:4100'}`, ''].join('\n'), { mode: 0o600 });
  try { chmodSync(AGENT_ENV, 0o600); } catch { /* windows */ }
}

function cmdSetupAgent() {
  const backend = opt('backend'); const token = process.env.FIELDFENCE_AGENT_TOKEN ?? opt('token');
  if (!backend || !token) die('usage: node scripts/demo.mjs setup-agent --backend http://<backend-ip>:4200   (token from the dashboard; pass via env FIELDFENCE_AGENT_TOKEN or --token)');
  try { new URL(backend); } catch { die('--backend must be a URL like http://192.168.1.20:4200'); }
  if (!/^ffa\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{20,}$/.test(token)) die('that does not look like a FieldFence agent token (ffa.<id>.<secret>)');
  ensureTargetEnv(); writeAgentEnv({ token, backendUrl: backend.replace(/\/$/, ''), targetUrl: opt('target') });
  console.log(`agent configured for backend ${backend}. Next: npm run demo:target   and   npm run demo:agent -- clean`);
}

function cmdBackend() { if (!existsSync(BACKEND_ENV)) die('run `npm run demo:setup` first'); ensureDashboardBuilt(false); const c = tsx('src/server.ts', [], { cwd: P('backend') }); c.on('exit', (code) => process.exit(code ?? 0)); for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => c.kill(s)); }

function cmdTarget() {
  ensureTargetEnv(); let child; let stopping = false;
  const launch = () => { child = tsx('src/server.ts', [], { cwd: P('target-api'), env: { ...process.env, TARGET_HOST: process.env.TARGET_HOST ?? opt('host', '127.0.0.1') } }); child.on('exit', () => { if (!stopping && !restarting) process.exit(1); }); };
  let restarting = false;
  // Like nodemon: when the developer's serializer edit is saved, restart the API so the change goes live.
  watchFile(SERIALIZER, { interval: 500 }, () => { restarting = true; console.log('\n[demo] serializer.ts changed → restarting target API'); child.once('exit', () => { restarting = false; launch(); }); child.kill('SIGTERM'); });
  launch(); for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stopping = true; child.kill(s); setTimeout(() => process.exit(0), 300); });
}

function cmdStart() {
  const run = (name, args) => { const c = spawn(NODE, [join(ROOT, 'scripts', 'demo.mjs'), ...args], { stdio: 'inherit' }); c.on('exit', (code) => { console.log(`[demo] ${name} exited (${code})`); kill(); }); return c; };
  const kids = [run('backend', ['backend']), run('target', ['target'])]; let done = false;
  const kill = () => { if (done) return; done = true; for (const k of kids) k.kill('SIGTERM'); setTimeout(() => process.exit(0), 500); };
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, kill);
}

const devChange = (...a) => { const r = spawnSync(NODE, [P('target-api', 'scripts', 'dev-change.js'), ...a], { encoding: 'utf-8' }); process.stdout.write(r.stdout ?? ''); process.stderr.write(r.stderr ?? ''); return r.status; };

function runAgent(label, extra = []) {
  if (!existsSync(AGENT_ENV)) die('no agent credentials: run `npm run demo:setup` (single computer) or `node scripts/demo.mjs setup-agent --backend …` (agent computer)');
  ensureTargetEnv(); const env = readEnv(AGENT_ENV);
  const cfg = JSON.parse(readFileSync(join(ROOT, 'demo', 'agent.config.json'), 'utf-8'));
  cfg.target.base_url = env.FIELDFENCE_TARGET_URL ?? 'http://127.0.0.1:4100'; cfg.backend = { url: env.FIELDFENCE_BACKEND_URL ?? 'http://127.0.0.1:4200', agent_token_env: 'FIELDFENCE_AGENT_TOKEN', timeout_ms: 10000 };
  const gen = join(DEMO_DIR, 'agent.config.json'); writeFileSync(gen, JSON.stringify(cfg, null, 2)); copyFileSync(join(ROOT, 'demo', 'policy.json'), join(DEMO_DIR, 'policy.json'));
  const r = spawnSync(NODE, ['--import', 'tsx', 'src/cli.ts', 'run', '--config', gen, '--run-label', label, '--submit', '--target-env-file', TARGET_ENV, '--agent-env-file', AGENT_ENV, ...extra], { cwd: P('agent'), stdio: 'inherit' });
  console.log(`\n[demo] agent exit code ${r.status}  (0 clean · 1 findings/check failure · 3 operational · 4 submission failed)`);
  return r.status ?? 3;
}
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

function cmdAgent() {
  const what = process.argv[3] ?? 'clean'; const label = `${what}-${stamp()}`;
  switch (what) {
    case 'clean': case 'run': return process.exit(runAgent(label));
    case 'breach': if (devChange('add', 'risk_flag') > 1) die('could not apply the change'); console.log('[demo] waiting for the target API to restart…'); setTimeout(() => process.exit(runAgent(label)), 3500); return;
    case 'drift': if (devChange('add', 'grade_explanation') > 1) die('could not apply the change'); console.log('[demo] waiting for the target API to restart…'); setTimeout(() => process.exit(runAgent(label)), 3500); return;
    case 'fix': devChange('reset'); console.log('[demo] waiting for the target API to restart…'); setTimeout(() => process.exit(runAgent(label)), 3500); return;
    default: die('usage: demo:agent -- clean | breach | drift | fix | run   (add --fail-on-drift to any)');
  }
}

function cmdReset() {
  devChange('reset');
  if (!existsSync(BACKEND_ENV)) die('no backend .env here (nothing to reset on this computer)', 0);
  const r = tsxSync(P('backend'), 'src/cli-admin.ts', ['reset-data', '--keep-agents', '--yes']); process.stdout.write(r.stdout ?? ''); process.stderr.write(r.stderr ?? '');
  console.log('\n[demo] reset done: clean serializer, empty runs/findings/events, agents and dashboard login kept.\n       If the backend is running, restart it (or reload the dashboard) so open pages and streams re-sync.');
}

const cmds = { setup: cmdSetup, 'setup-agent': cmdSetupAgent, start: cmdStart, backend: cmdBackend, target: cmdTarget, agent: cmdAgent, reset: cmdReset,
  help: () => console.log(`FieldFence demo driver
  setup [--host <ip|0.0.0.0>] [--port 4200] [--origins <csv>] [--rebuild]   create env files, build dashboard, create the demo agent (single computer)
  setup-agent --backend <url> [--token <ffa…>] [--target <url>]            computer A of a two-computer demo: store the agent credential
  start                      run backend + target API together (single computer)
  backend | target           run just one of them (two-computer demo: backend on B, target on A)
  agent clean|breach|drift|fix|run [--fail-on-drift]                       run the agent against the target and submit to the backend
  reset                      restore the clean serializer and empty backend data (keeps agents + login)`) };
(cmds[process.argv[2] ?? 'help'] ?? cmds.help)();
