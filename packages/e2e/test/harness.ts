// End-to-end harness: spawns the REAL target API, backend, benchmark servers and agent CLI as separate OS processes
// (no in-process shortcuts), on ephemeral ports with a throw-away SQLite file. The "dashboard" is an SSE consumer
// speaking the same protocol and cookie auth as the browser app.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export const REPO = resolve(__dirname, '..', '..', '..');
export const PKG = (n: string) => join(REPO, 'packages', n);
export const ADMIN_PASS = 'e2e-correct-horse-staple';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, host, () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
}
export function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) return i.address;
  return null;
}

export interface Proc { child: ChildProcess; log: () => string; stop: () => Promise<void>; exited: () => boolean }
export function start(cwd: string, file: string, env: Record<string, string>, args: string[] = []): Proc {
  let out = ''; let done = false;
  const child = spawn(process.execPath, ['--import', 'tsx', file, ...args], { cwd, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NODE_NO_WARNINGS: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout?.on('data', (d) => { out += d; if (out.length > 200_000) out = out.slice(-100_000); });
  child.stderr?.on('data', (d) => { out += d; if (out.length > 200_000) out = out.slice(-100_000); });
  child.on('exit', () => { done = true; });
  return {
    child, log: () => out, exited: () => done,
    stop: async () => { if (done) return; child.kill('SIGTERM'); for (let i = 0; i < 50 && !done; i++) await sleep(100); if (!done) child.kill('SIGKILL'); await sleep(50); },
  };
}
export async function waitHttp(url: string, ms = 20000, ok: (s: number) => boolean = (s) => s < 500): Promise<void> {
  const end = Date.now() + ms; let last = '';
  while (Date.now() < end) { try { const r = await fetch(url); if (ok(r.status)) return; last = String(r.status); } catch (e) { last = (e as Error).message; } await sleep(150); }
  throw new Error(`timeout waiting for ${url} (${last})`);
}

export interface CliResult { code: number | null; out: string }
export function runCli(cwd: string, file: string, args: string[], env: Record<string, string>, timeoutMs = 90000): CliResult {
  const r = spawnSync(process.execPath, ['--import', 'tsx', file, ...args], { cwd, encoding: 'utf-8', timeout: timeoutMs, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NODE_NO_WARNINGS: '1', ...env } });
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

// ---------------------------------------------------------------- the live serializer is edited like a developer would; ALWAYS restored
const SERIALIZER = join(PKG('target-api'), 'src', 'live', 'serializer.ts');
let protectedSerializer = false;
const V1 = join(PKG('target-api'), 'src', 'variants', 'serializer.v1.ts');
/** The committed live serializer IS the clean v1 build. Whatever state a previous crashed run left behind, always restore exactly that. */
export function protectSerializer(): void {
  if (protectedSerializer) return;
  protectedSerializer = true;
  process.on('exit', restoreSerializer);
}
export function restoreSerializer(): void { if (protectedSerializer) writeFileSync(SERIALIZER, readFileSync(V1)); }
export const devChange = (...a: string[]) => spawnSync(process.execPath, [join(PKG('target-api'), 'scripts', 'dev-change.js'), ...a], { encoding: 'utf-8' });

// ---------------------------------------------------------------- the stack
export interface StackOpts { backendHost?: string; targetHost?: string; allowedOrigins?: string; staticDir?: string }
export class Stack {
  dir = mkdtempSync(join(tmpdir(), 'ff-e2e-'));
  dbPath = join(this.dir, 'ff.db');
  targetTokens = { TARGET_TOKEN_S101: randomBytes(24).toString('hex'), TARGET_TOKEN_FACULTY_A: randomBytes(24).toString('hex'), TARGET_TOKEN_FACULTY_B: randomBytes(24).toString('hex'), TARGET_TOKEN_ADMIN1: randomBytes(24).toString('hex') };
  evidenceKey = randomBytes(24).toString('hex');
  backendPort = 0; targetPort = 0; backendHost = '127.0.0.1'; targetHost = '127.0.0.1';
  backend?: Proc; target?: Proc; bench?: Proc[] = [];
  agentToken = ''; agentId = '';
  constructor(public opts: StackOpts = {}) { this.backendHost = opts.backendHost ?? '127.0.0.1'; this.targetHost = opts.targetHost ?? '127.0.0.1'; }

  get backendUrl() { return `http://${this.backendHost}:${this.backendPort}`; }
  get targetUrl() { return `http://${this.targetHost}:${this.targetPort}`; }
  get backendEnv(): Record<string, string> {
    return { FIELDFENCE_DB_PATH: this.dbPath, FIELDFENCE_HOST: this.backendHost, FIELDFENCE_PORT: String(this.backendPort), FIELDFENCE_ADMIN_PASSWORD: ADMIN_PASS, FIELDFENCE_BCRYPT_COST: '4',
      ...(this.opts.allowedOrigins ? { FIELDFENCE_ALLOWED_ORIGINS: this.opts.allowedOrigins } : {}), ...(this.opts.staticDir ? { FIELDFENCE_STATIC_DIR: this.opts.staticDir } : {}) };
  }
  async init(): Promise<void> {
    this.backendPort = await freePort(this.backendHost); this.targetPort = await freePort(this.targetHost);
    const r = runCli(PKG('backend'), 'src/cli-admin.ts', ['create-agent', 'e2e-agent'], this.backendEnv);
    const m = /FIELDFENCE_AGENT_TOKEN=(ffa\.\S+)/.exec(r.out); if (!m) throw new Error('create-agent failed: ' + r.out);
    this.agentToken = m[1]!; this.agentId = /agent_id=(\S+)/.exec(r.out)![1]!;
    copyFileSync(join(REPO, 'demo', 'policy.json'), join(this.dir, 'policy.json'));
    const cfg = JSON.parse(readFileSync(join(REPO, 'demo', 'agent.config.json'), 'utf-8'));
    cfg.target.base_url = this.targetUrl; cfg.backend = { url: this.backendUrl, agent_token_env: 'FIELDFENCE_AGENT_TOKEN', timeout_ms: 4000 };
    writeFileSync(join(this.dir, 'agent.config.json'), JSON.stringify(cfg, null, 2));
  }
  async startBackend(): Promise<void> {
    this.backend = start(PKG('backend'), 'src/server.ts', this.backendEnv);
    await waitHttp(this.backendUrl + '/healthz').catch((e) => { throw new Error(e.message + '\n' + this.backend!.log()); });
  }
  async stopBackend(): Promise<void> { await this.backend?.stop(); }
  async startTarget(): Promise<void> {
    this.target = start(PKG('target-api'), 'src/server.ts', { ...this.targetTokens, TARGET_PORT: String(this.targetPort), TARGET_HOST: this.targetHost, TARGET_MODE: 'demo', TARGET_ENV_FILE: '/nonexistent/.env' });
    await waitHttp(this.targetUrl + '/__meta').catch((e) => { throw new Error(e.message + '\n' + this.target!.log()); });
  }
  async restartTarget(): Promise<void> { await this.target?.stop(); await this.startTarget(); }
  agentEnv(extra: Record<string, string> = {}): Record<string, string> {
    return { ...this.targetTokens, FIELDFENCE_AGENT_TOKEN: this.agentToken, FIELDFENCE_EVIDENCE_KEY: this.evidenceKey, ...extra };
  }
  agent(label: string, extraArgs: string[] = [], extraEnv: Record<string, string> = {}): CliResult {
    return runCli(PKG('agent'), 'src/cli.ts', ['run', '--config', join(this.dir, 'agent.config.json'), '--run-label', label, '--submit', ...extraArgs], this.agentEnv(extraEnv));
  }
  async stopAll(): Promise<void> { await this.target?.stop(); await this.backend?.stop(); for (const b of this.bench ?? []) await b.stop(); rmSync(this.dir, { recursive: true, force: true }); }

  // ---- dashboard-side client (same cookie + CSRF protocol as the browser app)
  cookie = '';
  async login(): Promise<void> {
    const r = await fetch(this.backendUrl + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-fieldfence-csrf': '1' }, body: JSON.stringify({ username: 'admin', password: ADMIN_PASS }) });
    if (r.status !== 200) throw new Error('login failed ' + r.status);
    this.cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  }
  async api<T = any>(path: string): Promise<T> { const r = await fetch(this.backendUrl + '/api/v1' + path, { headers: { cookie: this.cookie } }); if (!r.ok) throw new Error(`${path} -> ${r.status}`); return r.json() as Promise<T>; }
}

export interface SseEvent { id?: string; event: string; data: any }
export class SseClient {
  events: SseEvent[] = []; ended = false; status = 0; private ac = new AbortController();
  constructor(private url: string, private headers: Record<string, string>) {}
  async connect(): Promise<void> {
    const res = await fetch(this.url, { headers: { accept: 'text/event-stream', ...this.headers }, signal: this.ac.signal }); this.status = res.status;
    if (res.status !== 200 || !res.body) { this.ended = true; return; }
    void (async () => {
      const dec = new TextDecoder(); let buf = '';
      try { for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true }); let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2); if (block.startsWith(':') || block.startsWith('retry:')) continue;
          const ev: SseEvent = { event: 'message', data: null };
          for (const l of block.split('\n')) { if (l.startsWith('id: ')) ev.id = l.slice(4); else if (l.startsWith('event: ')) ev.event = l.slice(7); else if (l.startsWith('data: ')) ev.data = JSON.parse(l.slice(6)); }
          this.events.push(ev);
        } } } catch { /* aborted / connection reset */ }
      this.ended = true;
    })();
  }
  async waitFor(pred: (e: SseEvent[]) => boolean, ms = 8000): Promise<void> { const end = Date.now() + ms; while (!pred(this.events)) { if (Date.now() > end) throw new Error('SSE timeout; got ' + JSON.stringify(this.events.map((e) => e.event + ':' + e.id))); await sleep(50); } }
  async waitEnded(ms = 8000): Promise<void> { const end = Date.now() + ms; while (!this.ended) { if (Date.now() > end) throw new Error('stream did not end'); await sleep(50); } }
  get lastId(): string | undefined { return [...this.events].reverse().find((e) => e.id)?.id; }
  close(): void { this.ac.abort(); }
}
export { existsSync, sleep };
