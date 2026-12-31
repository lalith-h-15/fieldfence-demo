import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONTRACT_VERSION, ENGINE_REVISION } from '@fieldfence/contract';
import type { ExecutionResult, RunSubmission } from '@fieldfence/contract';
import type { RolePolicy } from '@fieldfence/engine';
import { runExecution } from '@fieldfence/agent';
import type { EndpointDef } from '@fieldfence/agent';
import { createApp } from '../src/app';
import { createAgent, ensureAdmin } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import type { Config } from '../src/config';
import { migrate, openDb } from '../src/db';
import type { Db } from '../src/db';
import { SseHub } from '../src/sse';
import { DemoManager } from '../src/demo/engine';
import type { DemoOptions } from '../src/demo/engine';

export const ADMIN_USER = 'admin';
export const ADMIN_PASS = 'correct-horse-battery-staple';

export interface TestBackend {
  url: string; db: Db; cfg: Config; hub: SseHub; dir: string; dbPath: string; server: Server; demo: DemoManager;
  agent: { agentId: string; token: string };
  stop: () => Promise<void>;
}

export async function startBackend(opts: { dir?: string; env?: Record<string, string>; keepDir?: boolean; heartbeatMs?: number; demo?: DemoOptions } = {}): Promise<TestBackend> {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'ff-be-'));
  const dbPath = join(dir, 'ff.db');
  const cfg = loadConfig({ FIELDFENCE_DB_PATH: dbPath, FIELDFENCE_ADMIN_PASSWORD: ADMIN_PASS, FIELDFENCE_BCRYPT_COST: '4', FIELDFENCE_PORT: '0', ...opts.env });
  const db = openDb(dbPath); migrate(db); await ensureAdmin(db, cfg);
  const existing = db.prepare("SELECT id FROM agents WHERE name = 'test-agent' AND revoked_at IS NULL").get();
  const agent = existing ? { agentId: (existing as { id: string }).id, token: '' } : createAgent(db, 'test-agent', 'test');
  const hub = new SseHub(db, cfg.maxSseClients, opts.heartbeatMs ?? 15_000);
  const demo = new DemoManager(opts.demo);
  const app = createApp({ db, cfg, hub, demo });
  const server = await new Promise<Server>((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return {
    url, db, cfg, hub, dir, dbPath, server, agent, demo,
    stop: async () => { hub.close(); demo.closeAll(); for (const s of sockets) s.destroy(); await new Promise<void>((r) => server.close(() => r())); try { db.close(); } catch { /* closed */ } if (!opts.keepDir) rmSync(dir, { recursive: true, force: true }); },
  };
}

// ---------------------------------------------------------------- real agent results against a stub target
export interface Item { identity?: string; path: string; status?: number; body?: unknown; ct?: string; expected_status?: number; object_access?: 'OWN' | 'FOREIGN' | 'NOT_APPLICABLE'; denial_scope?: 'FUNCTION' | 'OBJECT'; policy?: RolePolicy | null; id?: string; customKey?: string }

export const POLICY: RolePolicy = { allow: ['id', 'name'], deny: ['secret', 'risk_flag'] };
const KEY = { key: new Uint8Array(32).fill(5), keyId: 'a1b2c3d4', ephemeral: false, preview: false };

export async function buildSubmission(label: string, items: Item[], run: Partial<RunSubmission['run']> = {}): Promise<RunSubmission> {
  const target: Server = createServer((req, res) => {
    const it = items.find((i) => i.path === req.url);
    res.writeHead(it?.status ?? 200, { 'content-type': it?.ct ?? 'application/json' });
    res.end(it?.status === 204 ? undefined : JSON.stringify(it?.body ?? {}));
  });
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
  const runId = 'run_' + [...label].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').repeat(2);
  const started = new Date().toISOString();
  const results: ExecutionResult[] = [];
  try {
    for (const [n, it] of items.entries()) {
      const ep = { id: it.id ?? `e${n}`, identity: it.identity ?? 's101', path: it.path, expected_status: it.expected_status ?? 200, object_access: it.object_access ?? 'NOT_APPLICABLE', denial_scope: it.denial_scope ?? 'OBJECT', policy_key: it.policy === null ? null : it.customKey } as EndpointDef;
      results.push(await runExecution(ep, { baseUrl: base, timeoutMs: 2000, maxBodyBytes: 100000, tokens: { [ep.identity]: 'target-token-0000000000000000' }, policies: { [`${ep.identity}|${ep.path}`]: it.policy ?? POLICY, ...(it.customKey ? { [it.customKey]: it.policy ?? POLICY } : {}) }, runId, evidenceKey: KEY }));
    }
  } finally { await new Promise<void>((r) => target.close(() => r())); }
  return {
    schema_version: CONTRACT_VERSION,
    run: { run_id: runId, run_label: label, started_at: started, finished_at: new Date().toISOString(), config_fingerprint: 'a'.repeat(64), policy_fingerprint: 'b'.repeat(64), engine_revision: ENGINE_REVISION, engine_fingerprint: 'c'.repeat(64), evidence_key_id: 'a1b2c3d4', mode: 'run', target_origin: 'http://127.0.0.1:4100', target_meta: { serializer: 'v1', added_fields: [] }, ...run },
    results,
  };
}

export const CLEAN: Item[] = [{ id: 'self', path: '/api/students/101', body: { id: 101, name: 'A' } }];
export const BREACH: Item[] = [{ id: 'self', path: '/api/students/101', body: { id: 101, name: 'A', risk_flag: 'SECRET-SENTINEL-77' } }];
export const DRIFT: Item[] = [{ id: 'marks', path: '/api/students/101/marks', body: { id: 101, grade_explanation: 'SENTINEL-DRIFT-88' } }];

// ---------------------------------------------------------------- tiny HTTP client
export async function post(url: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, headers: r.headers, body: text ? safeJson(text) : null };
}
export async function get(url: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const r = await fetch(url + path, { headers });
  const text = await r.text();
  return { status: r.status, headers: r.headers, body: text ? safeJson(text) : null };
}
const safeJson = (t: string) => { try { return JSON.parse(t); } catch { return t; } };

export const agentAuth = (b: TestBackend, token = b.agent.token) => ({ authorization: `Bearer ${token}` });
export const submit = (b: TestBackend, sub: unknown, extra: Record<string, string> = {}, token = b.agent.token) =>
  post(b.url, '/api/agent/v1/runs', sub, { authorization: `Bearer ${token}`, ...(sub && typeof sub === 'object' && 'run' in (sub as object) ? { 'idempotency-key': (sub as RunSubmission).run.run_id } : {}), ...extra });

export async function login(b: TestBackend, username = ADMIN_USER, password = ADMIN_PASS): Promise<{ cookie: string; headers: Record<string, string> }> {
  const r = await post(b.url, '/api/v1/auth/login', { username, password }, { 'x-fieldfence-csrf': '1' });
  if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  return { cookie, headers: { cookie, 'x-fieldfence-csrf': '1' } };
}
export const count = (db: Db, table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
