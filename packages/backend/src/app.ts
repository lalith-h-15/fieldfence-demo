import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MAX_SUBMISSION_BYTES, POLICY_OVERRIDES_PATH, RunSubmissionSchema, SUBMIT_PATH } from '@fieldfence/contract';
import type { Config } from './config';
import { redactedConfig } from './config';
import { MIGRATIONS, schemaVersion, tx } from './db';
import type { Db } from './db';
import { checkSubmission } from './consistency';
import { HttpError, errorBody } from './errors';
import { appendEvent, pruneEvents } from './events';
import { ingestRun } from './ingest';
import * as q from './queries';
import { policyOverrides, recordDecision, reviewHistory, reviewQueue, type DecisionInput } from './reviews';
import { DUMMY_HASH, RateLimiter, generateAgentToken, newSessionId, parseAgentToken, safeEqualHex, sha256, verifyPassword, canonicalJson } from './security';
import { SseHub } from './sse';

export interface DemoHooks {
  enabled: boolean;
  reviewerUsername?: string;
  reviewerHint?: string;
  scan: () => Promise<{ run_id: string; verdict_counts: Record<string, number>; exit_code: number }>;
  reset: () => Promise<{ run_id: string; verdict_counts: Record<string, number>; exit_code: number }>;
}
export interface Deps { db: Db; cfg: Config; hub: SseHub; startedAt?: number; log?: (line: string) => void; demo?: DemoHooks }

const SESSION_COOKIE = 'ff_session';
const CSRF_HEADER = 'x-fieldfence-csrf';
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{2,59}$/;
export const VERSION = '0.1.0';

interface AgentCtx { id: string; name: string }
interface UserCtx { id: number; username: string; role: 'admin' | 'reviewer'; sessionHash: string }
declare module 'express-serve-static-core' { interface Locals { agent?: AgentCtx; user?: UserCtx } }

export function createApp(d: Deps) {
  const { db, cfg, hub } = d;
  const log = d.log ?? (() => undefined);
  const startedAt = d.startedAt ?? Date.now();
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  if (cfg.trustProxy) app.set('trust proxy', true);

  const authFail = new RateLimiter(30, 60_000);      // failed agent-token attempts per IP per minute
  const submitLimit = new RateLimiter(120, 60_000);  // submissions per agent per minute
  const loginIp = new RateLimiter(30, 15 * 60_000);  // login attempts per IP per 15 min
  const loginUser = new RateLimiter(5, 15 * 60_000); // failed logins per username per 15 min
  const demoScanLimit = new RateLimiter(10, 60_000); // fixed demo scan limit per IP per minute
  const demoResetLimit = new RateLimiter(5, 60_000); // demo reset limit per IP per minute

  const origins = new Set(cfg.allowedOrigins);
  const ip = (req: Request) => req.ip ?? req.socket.remoteAddress ?? 'unknown';
  const isHttps = (req: Request) => req.secure || req.headers['x-forwarded-proto'] === 'https' && cfg.trustProxy;

  // ---- global: security headers, CORS allow-list, access log (method + path + status only; never headers or bodies) ----
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    const connect = ["'self'", ...origins].join(' ');
    res.setHeader('Content-Security-Policy', `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src ${connect}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    const origin = req.headers.origin;
    if (origin && origins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', `content-type, ${CSRF_HEADER}, last-event-id`);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    }
    res.on('finish', () => { if (!req.path.endsWith('/events')) log(`${req.method} ${req.path} ${res.statusCode}`); });
    next();
  });

  app.get('/healthz', (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ status: 'ok', version: VERSION }); });

  // ============================ AGENT API (bearer token; completely separate from dashboard sessions) ============================
  const requireAgent: RequestHandler = (req, res, next) => {
    const deny = (): never => {
      if (!authFail.hit(ip(req))) throw new HttpError(429, 'RATE_LIMITED', 'Too many failed authentication attempts.');
      throw new HttpError(401, 'INVALID_TOKEN', 'Missing, invalid or revoked agent token.');
    };
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    const parsed = m ? parseAgentToken(m[1]!) : null;
    if (!parsed) return deny();
    const row = db.prepare('SELECT id, name, token_hash, revoked_at FROM agents WHERE id = ?').get(parsed.agentId) as { id: string; name: string; token_hash: string; revoked_at: string | null } | undefined;
    // Always compute the comparison so valid-id/invalid-secret and unknown-id take comparable time.
    const ok = safeEqualHex(row?.token_hash ?? '0'.repeat(64), sha256(parsed.secret)) && !!row && !row.revoked_at;
    if (!ok || !row) return deny();
    res.locals.agent = { id: row.id, name: row.name };
    next();
  };

  app.get('/api/agent/v1/ping', requireAgent, (_req, res) => {
    const a = res.locals.agent!;
    db.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').run(new Date().toISOString(), a.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, agent: { id: a.id, name: a.name } });
  });

  // Agents pull the reviewers' ALLOW/BLOCK decisions (as policy additions) before a run. Read-only; the agent still applies them with the frozen engine.
  app.get(POLICY_OVERRIDES_PATH, requireAgent, (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(policyOverrides(db)); });
  app.post(SUBMIT_PATH, requireAgent, express.raw({ type: () => true, limit: MAX_SUBMISSION_BYTES + 1024 }), (req, res) => {
    const agent = res.locals.agent!;
    if (!submitLimit.hit(agent.id)) throw new HttpError(429, 'RATE_LIMITED', 'Too many submissions; retry later.');
    if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || raw.length === 0) throw new HttpError(400, 'EMPTY_BODY', 'Request body is required.');
    if (raw.length > MAX_SUBMISSION_BYTES) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Submission exceeds ${MAX_SUBMISSION_BYTES} bytes.`);
    let body: unknown;
    try { body = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'INVALID_JSON', 'Body is not valid JSON.'); }

    // 1. the shared wire contract (strict: unknown fields, including any response body, are rejected)
    const parsed = RunSubmissionSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpError(400, 'INVALID_PAYLOAD', 'Submission does not match the FieldFence contract.', parsed.error.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), code: i.code, message: i.message })));
    }
    const sub = parsed.data;
    // 2. the Idempotency-Key header, when present, must be the run_id (a mismatch is a client bug we refuse to guess about)
    const idem = req.headers['idempotency-key'];
    if (idem !== undefined && idem !== sub.run.run_id) throw new HttpError(400, 'IDEMPOTENCY_KEY_MISMATCH', 'Idempotency-Key must equal run.run_id.');
    // 3. re-check every claimed decision against the frozen rules
    const problems = checkSubmission(sub);
    if (problems.length) throw new HttpError(422, 'INCONSISTENT_RESULT', 'Submission contradicts the frozen decision rules.', problems);

    // The agent identity comes ONLY from the authenticated token; the payload has no agent field to spoof.
    const receipt = ingestRun(db, cfg.eventRetention, agent, sub, sha256(canonicalJson(sub)));
    if (!receipt.duplicate) hub.notify();
    res.setHeader('Cache-Control', 'no-store');
    res.status(receipt.duplicate ? 200 : 201).json(receipt);
  });

  // ============================ DASHBOARD API (session cookie; agent tokens are NOT accepted here) ============================
  const parseCookies = (h: string | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const part of (h ?? '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
    return out;
  };
  const findSession = (req: Request): UserCtx | null => {
    const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!id || id.length > 100) return null;
    const hash = sha256(id);
    const row = db.prepare('SELECT s.user_id, s.expires_at, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?').get(hash) as { user_id: number; expires_at: string; username: string; role: 'admin' | 'reviewer' } | undefined;
    if (!row || Date.parse(row.expires_at) <= Date.now()) return null;
    return { id: row.user_id, username: row.username, role: row.role === 'reviewer' ? 'reviewer' : 'admin', sessionHash: hash };
  };
  const requireSession: RequestHandler = (req, res, next) => {
    const u = findSession(req);
    if (!u) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in required.');
    res.locals.user = u;
    next();
  };
  const requireAdmin: RequestHandler = (_req, res, next) => {
    if (res.locals.user?.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'This action requires an administrator account.');
    next();
  };
  // CSRF defence in depth: SameSite=Strict cookie + a custom header browsers will not send cross-site without CORS approval
  // + an Origin check on every state-changing request.
  const csrf: RequestHandler = (req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (req.headers[CSRF_HEADER] !== '1') throw new HttpError(403, 'CSRF_REJECTED', `Missing ${CSRF_HEADER} header.`);
    const origin = req.headers.origin;
    if (origin && !origins.has(origin) && origin !== `${req.protocol}://${req.headers.host}`) throw new HttpError(403, 'CSRF_REJECTED', 'Cross-origin request refused.');
    next();
  };
  const api = express.Router();
  api.use(csrf);
  api.use(express.json({ limit: '16kb' }));
  api.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  const cookieOpts = (req: Request, maxAgeMs: number): string => {
    const secure = cfg.cookieSecure === 'true' || (cfg.cookieSecure === 'auto' && isHttps(req));
    return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`;
  };

  api.post('/auth/login', async (req, res) => {
    const { username, password } = (req.body ?? {}) as { username?: unknown; password?: unknown };
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 80 || password.length > 200) throw new HttpError(400, 'INVALID_REQUEST', 'username and password are required.');
    const normalizedUsername = username.trim();
    if (normalizedUsername.length === 0 || password.length === 0) throw new HttpError(400, 'INVALID_REQUEST', 'username and password are required.');
    // Keyed by (client IP, username): an unauthenticated third party can no longer lock the real admin out by failing logins from elsewhere.
    const loginKey = `${ip(req)}|${normalizedUsername.toLowerCase()}`;
    if (!loginIp.hit(ip(req)) || !loginUser.hit(loginKey)) throw new HttpError(429, 'RATE_LIMITED', 'Too many login attempts; try again later.');
    const u = db.prepare('SELECT id, username, role, password_hash FROM users WHERE username = ?').get(normalizedUsername) as { id: number; username: string; role: 'admin' | 'reviewer'; password_hash: string } | undefined;
    const ok = await verifyPassword(password, u?.password_hash ?? DUMMY_HASH);
    if (!u || !ok) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.');
    loginUser.reset(loginKey);
    const s = newSessionId(); const now = new Date();
    db.prepare('INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?,?,?,?,?)').run(s.hash, u.id, now.toISOString(), new Date(now.getTime() + cfg.sessionTtlMs).toISOString(), now.toISOString());
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now.toISOString());
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${s.id}; ${cookieOpts(req, cfg.sessionTtlMs)}`);
    res.json({ user: { username: u.username, role: u.role === 'reviewer' ? 'reviewer' : 'admin' } });
  });
  api.post('/auth/logout', (req, res) => {
    const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (id) db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(id));
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; ${cookieOpts(req, 0)}`);
    res.json({ ok: true });
  });
  api.get('/auth/me', (req, res) => {
    const u = findSession(req);
    if (!u) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in required.');
    res.json({ user: { username: u.username, role: u.role } });
  });
  api.get('/demo/info', (_req, res) => {
    if (!d.demo?.enabled) { res.json({ enabled: false }); return; }
    res.json({
      enabled: true,
      synthetic: true,
      resets_on_restart: true,
      reviewer_username: d.demo.reviewerUsername ?? 'reviewer',
      reviewer_hint: d.demo.reviewerHint ?? null,
    });
  });

  const guarded = express.Router();
  guarded.use(requireSession);
  const modeOf = (req: Request) => (typeof req.query.mode === 'string' ? req.query.mode : 'run');

  guarded.get('/overview', (req, res) => { res.json(q.overview(db, modeOf(req), cfg.agentOnlineMs)); });
  guarded.get('/findings', (req, res) => { res.json(q.listFindings(db, { ...req.query, mode: modeOf(req) })); });
  guarded.get('/findings/:id', (req, res) => {
    const id = /^\d{1,12}$/.test(String(req.params.id)) ? Number(req.params.id) : -1;
    const f = q.getFinding(db, id); if (!f) throw new HttpError(404, 'NOT_FOUND', 'Finding not found.'); res.json(f);
  });
  guarded.get('/executions', (req, res) => { res.json(q.listExecutions(db, { ...req.query, mode: modeOf(req) })); });
  guarded.get('/executions/:id', (req, res) => {
    const id = String(req.params.id); if (!/^ex_[0-9a-f]{24}$/.test(id)) throw new HttpError(404, 'NOT_FOUND', 'Execution not found.');
    const e = q.getExecution(db, id); if (!e) throw new HttpError(404, 'NOT_FOUND', 'Execution not found.'); res.json(e);
  });
  guarded.get('/runs', (req, res) => { res.json({ items: q.listRuns(db, { ...req.query, mode: modeOf(req) }) }); });
  guarded.get('/targets', (req, res) => { res.json({ items: q.targets(db, modeOf(req)) }); });
  guarded.get('/agents', requireAdmin, (_req, res) => { res.json({ items: q.listAgents(db, cfg.agentOnlineMs) }); });

  guarded.post('/agents', requireAdmin, (req, res) => {
    const name = (req.body as { name?: unknown } | undefined)?.name;
    if (typeof name !== 'string' || !AGENT_NAME.test(name)) throw new HttpError(400, 'INVALID_REQUEST', 'name must be 3-60 characters: letters, digits, space, _ . -');
    if ((db.prepare('SELECT COUNT(*) AS n FROM agents WHERE revoked_at IS NULL').get() as { n: number }).n >= 100) throw new HttpError(409, 'LIMIT_REACHED', 'Too many active agents.');
    const t = generateAgentToken(); const now = new Date().toISOString();
    try {
      tx(db, () => {
        db.prepare('INSERT INTO agents (id, name, token_hash, created_at, created_by) VALUES (?,?,?,?,?)').run(t.agentId, name, t.tokenHash, now, res.locals.user!.username);
        appendEvent(db, 'agent.created', { agent_id: t.agentId, name });
      });
    } catch (e) {
      if (/UNIQUE/i.test(String((e as Error).message))) throw new HttpError(409, 'NAME_IN_USE', 'An active agent with this name already exists.');
      throw e;
    }
    hub.notify();
    // The ONLY time the raw token is ever returned. It cannot be recovered later because only its hash is stored.
    res.status(201).json({ agent: { id: t.agentId, name, created_at: now }, token: t.token, notice: 'Store this token now. It will not be shown again.' });
  });
  guarded.post('/agents/:id/revoke', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const r = tx(db, () => {
      const c = db.prepare('UPDATE agents SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(new Date().toISOString(), id);
      if (Number(c.changes) === 1) appendEvent(db, 'agent.revoked', { agent_id: id });
      return Number(c.changes);
    });
    if (r === 0) throw new HttpError(404, 'NOT_FOUND', 'No active agent with that id.');
    hub.notify();
    res.json({ ok: true });
  });

  // ---- review queue (dashboard users only) ----
  guarded.get('/reviews', (_req, res) => { res.json({ ...reviewQueue(db), history: reviewHistory(db, { limit: 25 }).items }); });
  guarded.get('/reviews/history', (req, res) => { res.json(reviewHistory(db, req.query)); });
  guarded.get('/reviews/export', (_req, res) => { res.json(policyOverrides(db)); });
  guarded.post('/reviews', (req, res) => {
    const row = recordDecision(db, (req.body ?? {}) as DecisionInput, res.locals.user!.username); // reviewer comes from the session, never from the body
    hub.notify();
    res.status(201).json({ decision: row });
  });

  guarded.get('/system', requireAdmin, (_req, res) => {
    const loopback = ['127.0.0.1', '::1', 'localhost'].includes(cfg.host);
    const warnings: string[] = [];
    if (!loopback) warnings.push('Backend is bound to a non-loopback address. Traffic is plain HTTP unless a TLS tunnel/proxy is used; do not expose it to untrusted networks.');
    if (cfg.allowedOrigins.length === 0) warnings.push('No cross-origin dashboard origins are configured; only same-origin access works.');
    res.json({
      version: VERSION, node: process.version, uptime_seconds: Math.round((Date.now() - startedAt) / 1000), bind: { host: cfg.host, port: cfg.port, loopback_only: loopback },
      database: { schema_version: schemaVersion(db), latest_migration: MIGRATIONS[MIGRATIONS.length - 1]!.id, rows: q.systemCounts(db), event_range: q.eventRange(db) },
      sse: { connected_clients: hub.size, max_clients: cfg.maxSseClients, retention_events: cfg.eventRetention },
      config: redactedConfig(cfg), warnings,
    });
  });

  // ---- fixed, rate-limited demo controls (only active when hosted demo mode is enabled) ----
  guarded.post('/demo/scan', async (req, res) => {
    if (!d.demo?.enabled) throw new HttpError(404, 'NOT_FOUND', 'Demo mode is not enabled.');
    if (!demoScanLimit.hit(ip(req))) throw new HttpError(429, 'RATE_LIMITED', 'Please wait a moment before running another demo scan.');
    const result = await d.demo.scan();
    hub.notify();
    res.json(result);
  });
  guarded.post('/demo/reset', async (req, res) => {
    if (!d.demo?.enabled) throw new HttpError(404, 'NOT_FOUND', 'Demo mode is not enabled.');
    if (!demoResetLimit.hit(ip(req))) throw new HttpError(429, 'RATE_LIMITED', 'Please wait a moment before resetting the demo again.');
    const result = await d.demo.reset();
    hub.notify();
    res.json(result);
  });

  guarded.get('/events', (req, res) => {
    const user = res.locals.user!;
    const cursor = SseHub.cursorFrom(req, req.query.lastEventId);
    if (!hub.attach(req, res, cursor, () => findSession(req)?.sessionHash === user.sessionHash)) throw new HttpError(503, 'TOO_MANY_STREAMS', 'Too many live connections.');
  });

  api.use(guarded);
  app.use('/api/v1', api);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'No such API route.')));

  // ============================ dashboard static files (production build), SPA fallback ============================
  const staticDir = cfg.staticDir ? resolve(cfg.staticDir) : undefined;
  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir, { index: false, dotfiles: 'ignore', maxAge: '1h', setHeaders: (r, p) => { if (p.endsWith('index.html')) r.setHeader('Cache-Control', 'no-store'); } }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.setHeader('Cache-Control', 'no-store'); res.sendFile('index.html', { root: staticDir, dotfiles: 'ignore' });
    });
  }

  // ---- errors: safe bodies only; unexpected errors are logged by message, never echoed to the client ----
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) { res.end(); return; }
    if (err instanceof HttpError) { res.status(err.status).json(errorBody(err.code, err.message, err.details)); return; }
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.too.large') { res.status(413).json(errorBody('PAYLOAD_TOO_LARGE', 'Request body is too large.')); return; }
    if (e?.type === 'entity.parse.failed') { res.status(400).json(errorBody('INVALID_JSON', 'Body is not valid JSON.')); return; }
    log(`internal error: ${err instanceof Error ? err.message : 'unknown'}`);
    res.status(500).json(errorBody('INTERNAL', 'Internal server error.'));
  });
  void pruneEvents;
  return app;
}
