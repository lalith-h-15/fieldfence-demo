// Public, read-only demo API. Deliberately separate from the session-protected dashboard API (/api/v1):
// no cookies are read or set, no production data is reachable, and every handler operates only on an isolated demo run.
import express from 'express';
import type { Request, RequestHandler } from 'express';
import { HttpError } from '../errors';
import { RateLimiter } from '../security';
import { DEMO_STAGES, DISCLOSURE, DemoManager } from './engine';

const CSRF_HEADER = 'x-fieldfence-csrf';

export function publicRouter(manager: DemoManager, origins: Set<string>, enabled: boolean, ipOf: (r: Request) => string): express.Router {
  const r = express.Router();
  const startLimit = new RateLimiter(8, 60_000);     // new demo runs per IP per minute
  const advanceLimit = new RateLimiter(120, 60_000); // stage executions per IP per minute

  r.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  r.use(express.json({ limit: '1kb' }));
  const gate: RequestHandler = (_req, _res, next) => { if (!enabled) throw new HttpError(404, 'DEMO_DISABLED', 'The public demo is disabled on this server.'); next(); };
  // POSTs need the custom header (a cross-site form cannot set it) and, when an Origin is sent, it must be ours.
  const post: RequestHandler = (req, _res, next) => {
    if (req.headers[CSRF_HEADER] !== '1') throw new HttpError(403, 'CSRF_REJECTED', `Missing ${CSRF_HEADER} header.`);
    const origin = req.headers.origin;
    if (origin && !origins.has(origin) && origin !== `${req.protocol}://${req.headers.host}`) throw new HttpError(403, 'CSRF_REJECTED', 'Cross-origin request refused.');
    next();
  };

  r.get('/status', (_req, res) => { res.json({ service: 'fieldfence-public', demo_enabled: enabled, active_demo_runs: manager.active }); });
  r.get('/demo', gate, (_req, res) => { res.json({ stages: DEMO_STAGES, disclosure: DISCLOSURE, limits: { idle_minutes: 10, max_concurrent_runs: 4 } }); });

  r.post('/demo/runs', gate, post, async (req, res) => {
    if (!startLimit.hit(ipOf(req))) throw new HttpError(429, 'RATE_LIMITED', 'Too many demo starts. Please wait a minute.');
    const run = await manager.create();
    res.status(201).json({ run: run.snapshot() });
  });
  r.get('/demo/runs/:id', gate, (req, res) => { res.json({ run: manager.get(String(req.params.id)).snapshot() }); });
  r.post('/demo/runs/:id/advance', gate, post, async (req, res) => {
    if (!advanceLimit.hit(ipOf(req))) throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Slow down a little.');
    res.json(await manager.get(String(req.params.id)).advance());
  });
  r.post('/demo/runs/:id/reset', gate, post, (req, res) => {
    const id = String(req.params.id);
    if (!/^dm_[0-9a-f]{16}$/.test(id)) throw new HttpError(404, 'NOT_FOUND', 'No such demo run.');
    res.json({ ok: true, existed: manager.reset(id) });
  });
  return r;
}
