import express from 'express';
import type { Request, Response } from 'express';
import { buildAuth } from './auth';
import { CLASSES, STUDENTS } from './data';
import { PORTAL_HTML, PORTAL_JS } from './portal';
import type { ClassRecord, Identity, Serializer, StudentRecord } from './types';

export interface AppOptions {
  serializer: Serializer;
  /** name -> bearer token */
  tokens: Record<Identity['name'], string>;
  /**
   * true  = BENCHMARK mode: reproduces the frozen benchmark's seeded defects
   *         (P01-P08 field leaks, F01 BFLA, O01/O02 BOLA).
   * false = DEMO mode: authorization is correct and the API starts clean.
   */
  seeded: boolean;
  /** Reported by /__meta so the agent/demo can see which build is running. */
  meta?: Record<string, unknown>;
}

const me = (res: Response) => res.locals.identity as Identity;

/** Who may read student `id`? Correct rules; seeded defects are layered on top in benchmark mode. */
function canViewStudent(who: Identity, id: number, seeded: boolean): boolean {
  if (who.role === 'admin') return true;
  if (who.role === 'student') {
    if (who.studentId === id) return true;
    return seeded && who.name === 's101' && id === 102; // seeded O01: BOLA, student reads a peer
  }
  return (who.classIds ?? []).some((cid) => CLASSES[cid]?.roster.some((r) => r.student_id === id));
}

export function createApp(opts: AppOptions) {
  const { serializer: ser, seeded } = opts;
  const so = { seededLeaks: seeded };
  const app = express();
  app.disable('x-powered-by');

  // Unauthenticated, read-only build info. Contains no student data.
  app.get('/__meta', (_req, res) => {
    res.json({ service: 'fieldfence-target-api', mode: seeded ? 'benchmark' : 'demo', ...opts.meta });
  });

  // Demo portal (static; no student data, no secrets). Same-origin so the page can call the API; strict CSP, no inline script.
  const CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  app.get('/portal', (_req, res) => { res.set({ 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).type('html').send(PORTAL_HTML); });
  app.get('/portal.js', (_req, res) => { res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).type('js').send(PORTAL_JS); });

  // Only GET is part of the MVP; refuse everything else before auth so nothing can mutate.
  app.use((req, res, next) => {
    if (req.method !== 'GET') {
      res.status(405).set('Allow', 'GET').json({ error: 'method_not_allowed' });
      return;
    }
    next();
  });

  app.use('/api', buildAuth(opts.tokens));

  const idParam = (req: Request): number => Number(req.params.id);

  app.get('/api/students', (_req, res) => {
    const who = me(res);
    let list: StudentRecord[];
    if (who.role === 'admin') list = Object.values(STUDENTS);
    else if (who.role === 'student') list = [STUDENTS[who.studentId!]!];
    else {
      const ids = new Set((who.classIds ?? []).flatMap((c) => CLASSES[c]!.roster.map((r) => r.student_id)));
      list = [...ids].map((i) => STUDENTS[i]!);
    }
    res.json(ser.serializeStudentList(list, who, so));
  });

  app.get('/api/students/:id', (req, res) => {
    const who = me(res);
    const id = idParam(req);
    if (!canViewStudent(who, id, seeded)) { res.status(403).json({ error: 'forbidden' }); return; }
    const s = STUDENTS[id];
    if (!s) { res.status(404).json({ error: 'not_found' }); return; }
    res.json(ser.serializeStudent(s, who, so));
  });

  app.get('/api/students/:id/marks', (req, res) => {
    const who = me(res);
    const id = idParam(req);
    // NB: marks reuse the student rule but WITHOUT the seeded O01 hole (G03 expects 403 on 102/marks).
    if (!canViewStudent(who, id, false)) { res.status(403).json({ error: 'forbidden' }); return; }
    const s = STUDENTS[id];
    if (!s) { res.status(404).json({ error: 'not_found' }); return; }
    res.json(ser.serializeMarks(s, who, so));
  });

  app.get('/api/faculty/classes/:id', (req, res) => {
    const who = me(res);
    const id = idParam(req);
    const allowed =
      who.role === 'admin' ||
      (who.role === 'faculty' && ((who.classIds ?? []).includes(id) || (seeded && who.name === 'faculty_a' && id === 202))); // seeded O02
    if (!allowed) { res.status(403).json({ error: 'forbidden' }); return; }
    const c: ClassRecord | undefined = CLASSES[id];
    if (!c) { res.status(404).json({ error: 'not_found' }); return; }
    const students = c.roster.map((r) => STUDENTS[r.student_id]!);
    res.json(ser.serializeClass(c, students, who, so));
  });

  app.get('/api/admin/students/:id', (req, res) => {
    const who = me(res);
    const id = idParam(req);
    const allowed = who.role === 'admin' || (seeded && who.name === 'faculty_a' && id === 101); // seeded F01: BFLA
    if (!allowed) { res.status(403).json({ error: 'forbidden' }); return; }
    const s = STUDENTS[id];
    if (!s) { res.status(404).json({ error: 'not_found' }); return; }
    res.json(ser.serializeAdminStudent(s, so));
  });

  app.use((_req, res) => { res.status(404).json({ error: 'not_found' }); });
  app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    console.error('[target-api] unhandled error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'internal_error' });
  });
  return app;
}
