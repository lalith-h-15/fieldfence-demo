// Public interactive demo: an ISOLATED, deterministic walk through a BOPLA regression, using the real FieldFence parts.
//
//   REAL    : a per-run target API (the project's own target-api app on a random loopback port, random tokens), the real agent
//             (`runAll`: real HTTP GETs, frozen engine, redacted evidence), the project's demo policy, the backend's own
//             consistency check and ingest into a per-run IN-MEMORY SQLite database, and the backend's own findings queries.
//   SIMULATED (and labelled as such in every response): the "pull request" (the demo swaps the serializer in-process) and the
//             CI runner. The CI gate result is derived from the agent's real exit code; no GitHub Actions run is involved.
//
// Nothing here touches the production database, the real agents or the review queue. Each stage is executed only when the client
// asks for it, so "pause" really pauses and every displayed result was computed at the moment it is shown.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, resolveEvidenceKey, runAll, runExitCode, summarize } from '@fieldfence/agent';
import type { EvidenceKey } from '@fieldfence/agent';
import type { ExecutionResult, RunSubmission } from '@fieldfence/contract';
import { createApp as createTargetApp } from '@fieldfence/target-api';
import cleanSerializer from '@fieldfence/target-api/src/variants/serializer.v1';
import type { Serializer } from '@fieldfence/target-api/src/types';
import demoConfig from '../../../../demo/agent.config.json';
import demoPolicy from '../../../../demo/policy.json';
import { createAgent } from '../bootstrap';
import { checkSubmission } from '../consistency';
import { migrate, openDb } from '../db';
import type { Db } from '../db';
import { HttpError } from '../errors';
import { ingestRun } from '../ingest';
import * as q from '../queries';
import { canonicalJson, sha256 } from '../security';
import { addedPaths, jsonDiff, removedPaths } from './jsondiff';
import type { DiffLine } from './jsondiff';

export const DEMO_STAGES = [
  { id: 'baseline', title: 'Clean baseline', simulated: false, summary: 'FieldFence calls the API as three different roles and compares every field it gets back with the policy.' },
  { id: 'change', title: 'A developer adds one line', simulated: true, summary: 'A new property, risk_flag, starts appearing in the student API. The code change is simulated; the API response you will see is real.' },
  { id: 'evaluate', title: 'FieldFence checks the new response', simulated: false, summary: 'The same checks run again. Each field in each response is compared with the role\'s allow and deny lists.' },
  { id: 'finding', title: 'Confirmed BOPLA', simulated: false, summary: 'A field the policy forbids for this role came back. The backend re-verifies the result against the frozen rules and records the finding.' },
  { id: 'gate_fail', title: 'The CI gate fails', simulated: true, summary: 'A pipeline running this check would stop here. The pipeline is simulated; the failing exit code is the agent\'s real one.' },
  { id: 'fix', title: 'The field is removed', simulated: true, summary: 'The developer removes the exposed property. The code change is simulated; the response you will see is real.' },
  { id: 'recheck', title: 'Re-check and green gate', simulated: false, summary: 'FieldFence runs again. The finding is resolved and the gate passes.' },
] as const;
export type StageId = (typeof DEMO_STAGES)[number]['id'];

export const DISCLOSURE = {
  real: ['The student API the checks run against (a real HTTP server created for your run only)', 'Every request, response and verdict (real agent, frozen rule engine, project policy)', 'The backend verification and findings (real consistency check, real ingest into a temporary in-memory database)', 'The CI exit code'],
  simulated: ['The pull request and the developer\'s code change (the demo swaps the serializer in the running process)', 'The CI pipeline (a local rehearsal; this is NOT GitHub Actions and no external CI ran)'],
  data: 'All student records are synthetic fixtures. No production data, real agents or review decisions are involved.',
};

/** Topology node and edge ids. Events name the component that performed the operation, so the UI maps events to nodes from data, not from guesses. */
export type NodeId = 'identity' | 'api' | 'agent' | 'policy' | 'backend' | 'ci';
export type EdgeId = 'creds' | 'req' | 'res' | 'eval' | 'verdict' | 'submit' | 'gate';
export interface DemoEvent { seq: number; t: string; level: 'info' | 'ok' | 'fail' | 'sim'; stage: StageId | 'run'; msg: string; actor: NodeId; edge?: EdgeId }
export interface ExecView {
  endpoint_id: string; identity: string; method: 'GET'; path: string; expected_status: number; http_status: number | null; duration_ms: number;
  verdict: string; exit_code: number; status_result: string; bola_result: string; bopla_outcome: string;
  breaches: string[]; drift: string[];
  observations: { property_path: string; policy_state: string; presence: string; decision: string }[];
  body: unknown;
}
interface Captured { status: number; body: unknown }
const MAX_BODY_VIEW = 8 * 1024;
function createEphemeralEvidenceKey(): EvidenceKey {
  // Reuses @fieldfence/agent's ephemeral key convention: 32 random bytes, keyId "ephemeral-<8 hex>", ephemeral: true.
  return resolveEvidenceKey({}, 'FIELDFENCE_DEMO_EVIDENCE_KEY', false);
}
const IDS = ['s101', 'faculty_a', 'faculty_b', 'admin1'] as const;

export interface DemoOptions {
  /** Test hook: build the "regressed" serializer from the clean one. Never reachable from the public API. */
  regress?: (clean: Serializer) => Serializer;
  idleMs?: number; maxAgeMs?: number; maxRuns?: number;
}

const defaultRegress = (clean: Serializer): Serializer => ({
  ...clean,
  // The "developer's one-line change": identical in effect to `out.risk_flag = s.risk_flag;` in the serializer variant v2.
  serializeStudent: (s, v, o) => { const out = clean.serializeStudent(s, v, o); out.risk_flag = s.risk_flag; return out; },
});

const PIPELINE_BASE = [
  { id: 'checkout', label: 'Checkout code', real: false },
  { id: 'install', label: 'Install dependencies', real: false },
  { id: 'build', label: 'Build and unit tests', real: false },
  { id: 'fieldfence', label: 'FieldFence authorization check', real: true },
  { id: 'merge', label: 'Merge allowed?', real: false },
] as const;

export class DemoRun {
  readonly id = 'dm_' + randomBytes(8).toString('hex');
  readonly createdAt = Date.now();
  touched = Date.now();
  next = 0;
  busy = false;
  failed = false;
  destroyed = false;
  readonly stages: Record<string, unknown>[] = [];
  readonly events: DemoEvent[] = [];
  private seq = 0;
  private server: Server | null = null;
  private dir = '';
  private db: Db | null = null;
  private serializer: Serializer;
  private readonly clean: Serializer = cleanSerializer;
  private readonly regressed: Serializer;
  private tokens: Record<string, string> = {};
  private meta: Record<string, unknown> = { version: 'clean', added_fields: [] as string[] };
  private baseUrl = '';
  private loaded: ReturnType<typeof loadConfig> | null = null;
  private baselineBodies = new Map<string, Captured>();
  private scans = 0;
  private lastSub: RunSubmission | null = null;
  private evidenceKey: EvidenceKey | null = createEphemeralEvidenceKey();

  constructor(private readonly opts: DemoOptions) {
    this.regressed = (opts.regress ?? defaultRegress)(this.clean);
    this.serializer = this.clean;
  }

  private log(level: DemoEvent['level'], stage: DemoEvent['stage'], msg: string, actor: NodeId, edge?: EdgeId): void {
    this.events.push({ seq: ++this.seq, t: new Date().toISOString(), level, stage, msg, actor, ...(edge ? { edge } : {}) });
  }

  async start(): Promise<void> {
    for (const n of IDS) this.tokens[n] = randomBytes(24).toString('hex');
    // A Serializer facade so the "developer's change" can be swapped without restarting the API.
    const facade: Serializer = {
      serializeStudent: (...a) => this.serializer.serializeStudent(...a), serializeStudentList: (...a) => this.serializer.serializeStudentList(...a),
      serializeMarks: (...a) => this.serializer.serializeMarks(...a), serializeClass: (...a) => this.serializer.serializeClass(...a),
      serializeAdminStudent: (...a) => this.serializer.serializeAdminStudent(...a),
    };
    const app = createTargetApp({ serializer: facade, tokens: this.tokens as never, seeded: false, meta: this.meta });
    this.server = await new Promise<Server>((res, rej) => { const s = app.listen(0, '127.0.0.1', () => res(s)); s.on('error', rej); });
    this.server.unref();
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    this.dir = mkdtempSync(join(tmpdir(), 'ff-demo-'));
    const cfg = { ...demoConfig, target: { ...demoConfig.target, base_url: this.baseUrl } };
    writeFileSync(join(this.dir, 'agent.config.json'), JSON.stringify(cfg));
    writeFileSync(join(this.dir, 'policy.json'), JSON.stringify(demoPolicy));
    this.loaded = loadConfig(join(this.dir, 'agent.config.json'));
    this.db = openDb(':memory:'); migrate(this.db);
    createAgent(this.db, 'public-demo-agent', 'demo');
    this.log('info', 'run', `Isolated demo environment created: private student API on 127.0.0.1:${new URL(this.baseUrl).port}, temporary in-memory database.`, 'api');
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    try { this.server?.close(); this.server?.closeAllConnections?.(); } catch { /* already closed */ }
    try { this.db?.close(); } catch { /* closed */ }
    if (this.dir) { try { rmSync(this.dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (this.evidenceKey) { this.evidenceKey.key.fill(0); this.evidenceKey = null; }
    this.tokens = {}; this.lastSub = null; this.loaded = null;
    this.server = null; this.db = null;
  }

  private assertAlive(): void {
    if (this.destroyed || !this.evidenceKey || !this.loaded || !this.db) {
      throw new HttpError(404, 'NOT_FOUND', 'No such demo run (it may have expired). Start a new run.');
    }
  }

  snapshot(): Record<string, unknown> {
    return { id: this.id, next_stage: this.next < DEMO_STAGES.length ? DEMO_STAGES[this.next]!.id : null, complete: this.next >= DEMO_STAGES.length, failed: this.failed, stages: this.stages, events: this.events, expires_at: new Date(this.touched + (this.opts.idleMs ?? 10 * 60_000)).toISOString() };
  }

  // ------------------------------------------------------------------------------------------ execution helpers
  private async scan(label: string): Promise<{ sub: RunSubmission; views: ExecView[]; exit: number; counts: Record<string, number> }> {
    const byToken = new Map(Object.entries(this.tokens).map(([k, v]) => [v, k]));
    const captured = new Map<string, Captured>();
    const fetchImpl: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      try {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        const who = byToken.get(auth.replace(/^Bearer /, ''));
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (who && url.pathname.startsWith('/api/')) {
          const text = await res.clone().text();
          let body: unknown = null;
          if (text.length <= MAX_BODY_VIEW) { try { body = JSON.parse(text); } catch { body = null; } }
          captured.set(`${who}|${url.pathname}`, { status: res.status, body });
        }
      } catch { /* capture is best-effort; never affects the verdict */ }
      return res;
    };
    this.scans++;
    this.assertAlive();
    const sub = await runAll(this.loaded!, { runLabel: `public-demo-${this.id.slice(3, 11)}-${label}`, tokens: this.tokens, evidenceKey: this.evidenceKey!, fetchImpl, mode: 'run' });
    this.assertAlive();
    const problems = checkSubmission(sub); // the backend's own re-verification against the frozen decision rules
    if (problems.length) throw new Error('backend consistency check rejected the run: ' + problems[0]);
    ingestRun(this.db!, 5000, this.agent(), sub, sha256(canonicalJson(sub)));
    const views = sub.results.map((r) => view(r, captured.get(`${r.identity}|${r.path}`)));
    for (const v of views) this.baselineBodies.set(`${label}|${v.identity}|${v.path}`, { status: v.http_status ?? 0, body: v.body });
    this.lastSub = sub;
    return { sub, views, exit: runExitCode(sub.results), counts: summarize(sub.results) };
  }

  private agent(): { id: string; name: string } {
    const a = this.db!.prepare('SELECT id, name FROM agents LIMIT 1').get() as { id: string; name: string };
    return a;
  }

  private findings(status: 'active' | 'resolved'): Record<string, unknown>[] {
    const r = q.listFindings(this.db!, { mode: 'run', view: 'latest', status, limit: 20, sort: 'created_at', dir: 'asc' });
    return r.items.map((f) => {
      const full = q.getFinding(this.db!, Number(f.id));
      return { id: f.id, class: f.class, category: f.category, severity: f.severity, identity: f.identity, endpoint_id: f.endpoint_id, path: f.path, property_path: f.property_path, policy_state: f.policy_state, presence: f.presence, explanation: f.explanation, active: f.active, evidence: full?.evidence ?? null };
    });
  }

  private async probe(label: string): Promise<{ status: number; body: unknown }> {
    this.assertAlive();
    const r = await fetch(`${this.baseUrl}/api/students/101`, { headers: { authorization: `Bearer ${this.tokens.s101}`, accept: 'application/json' } });
    const body = await r.json();
    this.assertAlive();
    void label;
    return { status: r.status, body };
  }

  private pipeline(fieldfenceExit: number): Record<string, unknown>[] {
    return PIPELINE_BASE.map((n) => {
      if (n.id === 'fieldfence') return { ...n, state: fieldfenceExit === 0 ? 'passed' : 'failed', detail: `exit code ${fieldfenceExit}` };
      if (n.id === 'merge') return { ...n, state: fieldfenceExit === 0 ? 'passed' : 'blocked', detail: fieldfenceExit === 0 ? 'merge allowed' : 'merge blocked' };
      return { ...n, state: fieldfenceExit === 3 ? 'skipped' : 'passed', detail: 'simulated step' };
    });
  }

  // ------------------------------------------------------------------------------------------ the seven stages
  async advance(): Promise<Record<string, unknown>> {
    if (this.failed) throw new HttpError(409, 'DEMO_FAILED', 'This demo run failed earlier. Start a new run.');
    this.assertAlive();
    if (this.next >= DEMO_STAGES.length) throw new HttpError(409, 'DEMO_COMPLETE', 'The demo has finished. Start a new run to replay it.');
    if (this.busy) throw new HttpError(409, 'DEMO_BUSY', 'A stage is still running.');
    this.busy = true; this.touched = Date.now();
    const def = DEMO_STAGES[this.next]!;
    const before = this.events.length;
    try {
      const data = await this.runStage(def.id);
      this.assertAlive();
      const stage = { id: def.id, index: this.next, title: def.title, simulated: def.simulated, summary: def.summary, finished_at: new Date().toISOString(), ...data };
      this.stages.push(stage); this.next++;
      return { stage, events: this.events.slice(before), next_stage: this.next < DEMO_STAGES.length ? DEMO_STAGES[this.next]!.id : null, complete: this.next >= DEMO_STAGES.length };
    } catch (e) {
      if (this.destroyed || (e instanceof HttpError && e.status === 404)) {
        throw new HttpError(404, 'NOT_FOUND', 'No such demo run (it may have expired). Start a new run.');
      }
      this.failed = true;
      this.log('fail', def.id, `Stage "${def.title}" failed. Nothing was substituted; this run is stopped.`, 'agent');
      throw new HttpError(500, 'DEMO_STAGE_FAILED', `Stage "${def.title}" failed. Nothing was faked; start a new run.`);
    } finally { this.busy = false; if (!this.destroyed) this.touched = Date.now(); }
  }

  private async runStage(id: StageId): Promise<Record<string, unknown>> {
    switch (id) {
      case 'baseline': {
        this.log('info', id, 'Running the agent: 13 real GET requests as student s101, faculty_a and admin1.', 'agent', 'req');
        const s = await this.scan('baseline');
        this.log(s.exit === 0 ? 'ok' : 'fail', id, `Baseline finished: ${fmt(s.counts)}. Agent exit code ${s.exit}.`, 'backend', 'submit');
        return { kind: 'scan', results: s.views, counts: s.counts, exit_code: s.exit, run_id: s.sub.run.run_id, policy_fingerprint: s.sub.run.policy_fingerprint.slice(0, 12), backend: { verified: true, findings_active: this.findings('active').length } };
      }
      case 'change': {
        this.serializer = this.regressed; this.meta.version = 'changed'; this.meta.added_fields = ['risk_flag'];
        this.log('sim', id, 'SIMULATED pull request: the serializer now also copies risk_flag into the student response.', 'api');
        const before = this.baselineBodies.get('baseline|s101|/api/students/101');
        const after = await this.probe('after-change');
        this.log('info', id, `Real request: GET /api/students/101 as s101 → HTTP ${after.status}.`, 'api', 'res');
        const lines = jsonDiff(before?.body ?? {}, after.body);
        return { kind: 'change', code_diff: CODE_ADD, request: { method: 'GET', path: '/api/students/101', identity: 's101' }, http_status: after.status, before: before?.body ?? null, after: after.body, json_diff: lines, added: addedPaths(lines), removed: removedPaths(lines) };
      }
      case 'evaluate': {
        this.log('info', id, 'Running the agent again with the same policy.', 'agent', 'req');
        const s = await this.scan('changed');
        const bad = s.views.filter((v) => v.breaches.length);
        for (const v of bad) this.log('fail', id, `${v.identity} ${v.path}: forbidden field ${v.breaches.join(', ')} was returned (${v.verdict}).`, 'policy', 'verdict');
        if (!bad.length) this.log('ok', id, `No forbidden fields found: ${fmt(s.counts)}.`, 'policy', 'verdict');
        return { kind: 'scan', results: s.views, counts: s.counts, exit_code: s.exit, run_id: s.sub.run.run_id, policy_fingerprint: s.sub.run.policy_fingerprint.slice(0, 12), backend: { verified: true } };
      }
      case 'finding': {
        const list = this.findings('active');
        this.log(list.length ? 'fail' : 'ok', id, list.length ? `Backend recorded ${list.length} active finding(s): ${list.map((f) => `${f.class} ${f.property_path}`).join('; ')}.` : 'Backend recorded no active findings.', 'backend', 'submit');
        return { kind: 'findings', findings: list, backend_checked: 'checkSubmission (frozen rules) then ingest into the run\'s temporary database' };
      }
      case 'gate_fail': {
        const exit = this.lastSub ? runExitCode(this.lastSub.results) : 3;
        this.log('sim', id, 'SIMULATED CI pipeline (local rehearsal, not GitHub Actions) running: fieldfence-agent run --config agent.config.json', 'ci', 'gate');
        this.log(exit === 0 ? 'ok' : 'fail', id, exit === 0 ? 'Gate passed (exit 0).' : `Gate failed: agent exit code ${exit}. Merge blocked.`, 'ci', 'gate');
        return { kind: 'gate', exit_code: exit, status: exit === 0 ? 'passed' : 'failed', pipeline: this.pipeline(exit), command: 'fieldfence-agent run --config agent.config.json', disclosure: 'Simulated pipeline. The exit code shown is the real result of the agent run in stage 3. No external CI executed.' };
      }
      case 'fix': {
        this.serializer = this.clean; this.meta.version = 'clean'; this.meta.added_fields = [];
        this.log('sim', id, 'SIMULATED fix: the serializer no longer copies risk_flag.', 'api');
        const prev = this.baselineBodies.get('changed|s101|/api/students/101');
        const after = await this.probe('after-fix');
        this.log('info', id, `Real request: GET /api/students/101 as s101 → HTTP ${after.status}.`, 'api', 'res');
        const lines = jsonDiff(prev?.body ?? {}, after.body);
        return { kind: 'change', code_diff: CODE_REMOVE, request: { method: 'GET', path: '/api/students/101', identity: 's101' }, http_status: after.status, before: prev?.body ?? null, after: after.body, json_diff: lines, added: addedPaths(lines), removed: removedPaths(lines) };
      }
      case 'recheck': {
        this.log('info', id, 'Running the agent a third time.', 'agent', 'req');
        const s = await this.scan('fixed');
        const resolved = this.findings('resolved'); const active = this.findings('active');
        this.log(s.exit === 0 ? 'ok' : 'fail', id, `Re-check finished: ${fmt(s.counts)}. Exit code ${s.exit}. Active findings: ${active.length}; resolved: ${resolved.length}.`, 'backend', 'submit');
        return { kind: 'scan', results: s.views, counts: s.counts, exit_code: s.exit, run_id: s.sub.run.run_id, policy_fingerprint: s.sub.run.policy_fingerprint.slice(0, 12), gate: { status: s.exit === 0 ? 'passed' : 'failed', pipeline: this.pipeline(s.exit) }, backend: { verified: true, findings_active: active.length, findings_resolved: resolved.length }, resolved };
      }
    }
  }
}

const CODE_ADD: { kind: 'ctx' | 'add' | 'del'; text: string }[] = [
  { kind: 'ctx', text: '  const out = { id: s.id, name: s.name, email: s.email, profile };' },
  { kind: 'add', text: '  out.risk_flag = s.risk_flag;' },
  { kind: 'ctx', text: '  return out;' },
];
const CODE_REMOVE = CODE_ADD.map((l) => (l.kind === 'add' ? { kind: 'del' as const, text: l.text } : l));
const fmt = (c: Record<string, number>): string => Object.entries(c).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(', ') || 'nothing';

function view(r: ExecutionResult, cap: Captured | undefined): ExecView {
  return {
    endpoint_id: r.endpoint_id, identity: r.identity, method: 'GET', path: r.path, expected_status: r.expected_status, http_status: r.http.status ?? null, duration_ms: r.duration_ms,
    verdict: r.verdict, exit_code: r.exit_code, status_result: r.status_result, bola_result: r.bola_result, bopla_outcome: r.bopla.outcome,
    breaches: r.bopla.breaches, drift: r.bopla.drift,
    observations: r.bopla.observations.map((o) => ({ property_path: o.property_path, policy_state: o.policy_state, presence: o.presence, decision: o.decision })),
    body: cap?.body ?? null,
  };
}

// ------------------------------------------------------------------------------------------ manager (limits, expiry, isolation)
export class DemoManager {
  private runs = new Map<string, DemoRun>();
  private timer: NodeJS.Timeout | null = null;
  private starting = 0;
  constructor(private readonly opts: DemoOptions = {}) {}

  get active(): number { return this.runs.size; }
  private idleMs(): number { return this.opts.idleMs ?? 10 * 60_000; }
  private maxAgeMs(): number { return this.opts.maxAgeMs ?? 30 * 60_000; }
  private maxRuns(): number { return this.opts.maxRuns ?? 4; }

  sweep(now = Date.now()): number {
    let n = 0;
    for (const [id, r] of this.runs) if (!r.busy && (now - r.touched > this.idleMs() || now - r.createdAt > this.maxAgeMs())) { r.destroy(); this.runs.delete(id); n++; }
    return n;
  }

  async create(): Promise<DemoRun> {
    this.sweep();
    if (this.runs.size + this.starting >= this.maxRuns()) throw new HttpError(503, 'DEMO_BUSY', 'The demo is busy right now. Please try again in a minute.');
    this.starting++;
    const run = new DemoRun(this.opts);
    try { await run.start(); } catch (e) { run.destroy(); throw e; } finally { this.starting--; }
    this.runs.set(run.id, run);
    if (!this.timer) { this.timer = setInterval(() => { this.sweep(); if (!this.runs.size && this.timer) { clearInterval(this.timer); this.timer = null; } }, 30_000); this.timer.unref(); }
    return run;
  }

  get(id: string): DemoRun {
    const r = /^dm_[0-9a-f]{16}$/.test(id) ? this.runs.get(id) : undefined;
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'No such demo run (it may have expired). Start a new run.');
    return r;
  }

  reset(id: string): boolean {
    const r = this.runs.get(id); if (!r) return false;
    if (r.busy) throw new HttpError(409, 'DEMO_BUSY', 'A stage is currently running. Wait for it to finish and try resetting again.');
    r.destroy(); this.runs.delete(id); return true;
  }

  closeAll(): void { for (const r of this.runs.values()) r.destroy(); this.runs.clear(); if (this.timer) { clearInterval(this.timer); this.timer = null; } }
}
export type { DiffLine };
