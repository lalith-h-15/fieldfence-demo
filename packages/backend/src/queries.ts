// Read models for the dashboard. Every number shown in the UI is computed here from persisted rows; nothing is cached,
// simulated or randomly generated. All user-supplied values are bound parameters; sort columns come from fixed whitelists.
import type { Db } from './db';
import { maxSeq, minSeq } from './events';

type Params = (string | number | null)[];
type Row = Record<string, unknown>;
const all = (db: Db, sql: string, p: Params = []): Row[] => db.prepare(sql).all(...p) as unknown as Row[];
const one = (db: Db, sql: string, p: Params = []): Row | undefined => db.prepare(sql).get(...p) as unknown as Row | undefined;
const num = (v: unknown): number => Number(v ?? 0);
const json = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : null);

const clampInt = (v: unknown, def: number, min: number, max: number): number => {
  const n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : def;
  return Math.min(max, Math.max(min, n));
};
const esc = (s: string): string => s.replace(/[\\%_]/g, (c) => '\\' + c);

/** A finding is ACTIVE while the most recent execution of the same check (agent + execution_key) is the one that produced it. */
const ACTIVE = `(f.execution_id = (SELECT e2.execution_id FROM executions e2 WHERE e2.agent_id = f.agent_id AND e2.execution_key = e.execution_key
                 ORDER BY e2.started_at DESC, e2.rowid DESC LIMIT 1))`;

const modeClause = (mode: unknown, col: string, p: Params): string => {
  if (mode === 'all') return '1=1';
  p.push(mode === 'benchmark' ? 'benchmark' : 'run');
  return `${col} = ?`;
};

// ------------------------------------------------------------------------------------------------ findings
const SEV_ORDER = `CASE f.severity WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 WHEN 'REVIEW' THEN 3 ELSE 4 END`;
const FINDING_SORT: Record<string, string> = {
  created_at: 'f.id', severity: SEV_ORDER, class: 'f.class', identity: 'f.identity', path: 'f.path', property_path: 'f.property_path',
};
const FINDING_SELECT = `SELECT f.id, f.finding_key, f.execution_id, f.run_id, f.agent_id, ag.name AS agent_name, f.class, f.category, f.severity, f.identity,
  f.endpoint_id, f.path, f.property_path, f.policy_state, f.presence, f.explanation, f.mode, f.target_origin, f.api_version, f.created_at,
  e.http_status, ${ACTIVE} AS active, (SELECT COUNT(*) FROM findings f3 WHERE f3.finding_key = f.finding_key) AS occurrences
  FROM findings f JOIN executions e ON e.execution_id = f.execution_id JOIN agents ag ON ag.id = f.agent_id`;

export function listFindings(db: Db, q: Record<string, unknown>): { items: Row[]; total: number } {
  const p: Params = []; const w: string[] = [modeClause(q.mode, 'f.mode', p)];
  const eq = (key: string, col: string, allowed?: string[]) => {
    const v = q[key];
    if (typeof v === 'string' && v && (!allowed || allowed.includes(v))) { w.push(`${col} = ?`); p.push(v); }
  };
  eq('class', 'f.class'); eq('category', 'f.category', ['SECURITY', 'DRIFT', 'CHECK_FAILURE', 'OPERATIONAL']);
  eq('severity', 'f.severity', ['CRITICAL', 'HIGH', 'MEDIUM', 'REVIEW', 'INFO']); eq('identity', 'f.identity'); eq('agent_id', 'f.agent_id');
  eq('execution_id', 'f.execution_id');
  if (typeof q.q === 'string' && q.q.trim()) {
    const like = `%${esc(q.q.trim().slice(0, 100))}%`;
    w.push(`(f.path LIKE ? ESCAPE '\\' OR f.property_path LIKE ? ESCAPE '\\' OR f.endpoint_id LIKE ? ESCAPE '\\' OR f.identity LIKE ? ESCAPE '\\')`);
    p.push(like, like, like, like);
  }
  if ((q.view ?? 'latest') !== 'all') w.push('f.id = (SELECT MAX(f4.id) FROM findings f4 WHERE f4.finding_key = f.finding_key)');
  if (q.status === 'active') w.push(ACTIVE); else if (q.status === 'resolved') w.push(`NOT ${ACTIVE}`);

  const where = w.join(' AND ');
  const sort = FINDING_SORT[String(q.sort)] ?? FINDING_SORT.created_at!;
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const limit = clampInt(q.limit, 50, 1, 200); const offset = clampInt(q.offset, 0, 0, 1_000_000);
  const total = num(one(db, `SELECT COUNT(*) AS n FROM findings f JOIN executions e ON e.execution_id = f.execution_id WHERE ${where}`, p)?.n);
  const items = all(db, `${FINDING_SELECT} WHERE ${where} ORDER BY ${sort} ${dir}, f.id DESC LIMIT ? OFFSET ?`, [...p, limit, offset]).map(shapeFinding);
  return { items, total };
}

const shapeFinding = (r: Row): Row => ({ ...r, active: num(r.active) === 1 });

export function getFinding(db: Db, id: number): Row | null {
  const r = one(db, `${FINDING_SELECT} WHERE f.id = ?`, [id]);
  if (!r) return null;
  const ev = one(db, 'SELECT evidence_json FROM evidence WHERE finding_id = ?', [id]);
  return { ...shapeFinding(r), evidence: ev ? json(ev.evidence_json) : null };
}

// ------------------------------------------------------------------------------------------------ executions
const EXEC_SORT: Record<string, string> = { started_at: 'e.started_at', verdict: 'e.verdict', identity: 'e.identity', path: 'e.path', duration_ms: 'e.duration_ms', finding_count: 'e.finding_count' };
const EXEC_SELECT = `SELECT e.execution_id, e.run_id, e.agent_id, ag.name AS agent_name, r.target_origin, r.run_label, r.mode, e.external_ref, e.endpoint_id, e.identity, e.path,
  e.expected_status, e.http_status, e.started_at, e.duration_ms, e.status_result, e.bola_result, e.bopla_outcome, e.verdict, e.exit_code, e.operational_code, e.finding_count,
  r.finished_at AS run_finished_at FROM executions e JOIN runs r ON r.run_id = e.run_id JOIN agents ag ON ag.id = e.agent_id`;

export function listExecutions(db: Db, q: Record<string, unknown>): { items: Row[]; total: number } {
  const p: Params = []; const w: string[] = [modeClause(q.mode, 'r.mode', p)];
  const eq = (key: string, col: string) => { const v = q[key]; if (typeof v === 'string' && v) { w.push(`${col} = ?`); p.push(v); } };
  eq('verdict', 'e.verdict'); eq('identity', 'e.identity'); eq('agent_id', 'e.agent_id'); eq('run_id', 'e.run_id');
  if (typeof q.q === 'string' && q.q.trim()) {
    const like = `%${esc(q.q.trim().slice(0, 100))}%`;
    w.push(`(e.path LIKE ? ESCAPE '\\' OR e.endpoint_id LIKE ? ESCAPE '\\' OR e.identity LIKE ? ESCAPE '\\' OR e.execution_id LIKE ? ESCAPE '\\')`);
    p.push(like, like, like, like);
  }
  const where = w.join(' AND ');
  const sort = EXEC_SORT[String(q.sort)] ?? 'e.started_at'; const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const limit = clampInt(q.limit, 50, 1, 200); const offset = clampInt(q.offset, 0, 0, 1_000_000);
  const total = num(one(db, `SELECT COUNT(*) AS n FROM executions e JOIN runs r ON r.run_id = e.run_id WHERE ${where}`, p)?.n);
  return { items: all(db, `${EXEC_SELECT} WHERE ${where} ORDER BY ${sort} ${dir}, e.rowid DESC LIMIT ? OFFSET ?`, [...p, limit, offset]), total };
}

export function getExecution(db: Db, id: string): Row | null {
  const r = one(db, `${EXEC_SELECT} WHERE e.execution_id = ?`, [id]);
  if (!r) return null;
  const full = one(db, 'SELECT result_json FROM executions WHERE execution_id = ?', [id]);
  const fs = all(db, `${FINDING_SELECT} WHERE f.execution_id = ? ORDER BY f.id`, [id]).map(shapeFinding);
  const withEv = fs.map((f) => { const ev = one(db, 'SELECT evidence_json FROM evidence WHERE finding_id = ?', [num(f.id)]); return { ...f, evidence: ev ? json(ev.evidence_json) : null }; });
  return { ...r, result: json(full?.result_json), findings: withEv };
}

export function listRuns(db: Db, q: Record<string, unknown>): Row[] {
  const p: Params = []; const mode = modeClause(q.mode, 'r.mode', p);
  const limit = clampInt(q.limit, 10, 1, 100);
  return all(db, `SELECT r.run_id, r.agent_id, ag.name AS agent_name, r.run_label, r.mode, r.started_at, r.finished_at, r.received_at, r.target_origin, r.execution_count, r.finding_count,
    (SELECT COUNT(*) FROM executions e WHERE e.run_id = r.run_id AND e.verdict = 'PASS') AS passed,
    (SELECT COUNT(*) FROM executions e WHERE e.run_id = r.run_id AND e.verdict = 'OPERATIONAL_ERROR') AS operational_errors,
    (SELECT COUNT(*) FROM findings f WHERE f.run_id = r.run_id AND f.category = 'SECURITY') AS security_findings,
    (SELECT COUNT(*) FROM findings f WHERE f.run_id = r.run_id AND f.category = 'DRIFT') AS drift_findings
    FROM runs r JOIN agents ag ON ag.id = r.agent_id WHERE ${mode} ORDER BY r.received_at DESC, r.rowid DESC LIMIT ?`, [...p, limit]);
}

// ------------------------------------------------------------------------------------------------ overview
export function overview(db: Db, mode: unknown, onlineMs: number, now = Date.now()): Row {
  const p1: Params = []; const m1 = modeClause(mode, 'r.mode', p1);
  const verdictRows = all(db, `SELECT e.verdict, COUNT(*) AS n FROM executions e JOIN runs r ON r.run_id = e.run_id WHERE ${m1} GROUP BY e.verdict`, p1);
  const verdicts: Record<string, number> = {}; let total = 0;
  for (const v of verdictRows) { verdicts[String(v.verdict)] = num(v.n); total += num(v.n); }

  const p2: Params = []; const m2 = modeClause(mode, 'f.mode', p2);
  const cat = (c: string, active: boolean) => num(one(db, `SELECT COUNT(*) AS n FROM findings f JOIN executions e ON e.execution_id = f.execution_id WHERE ${m2} AND f.category = ? ${active ? `AND ${ACTIVE}` : ''}`, [...p2, c])?.n);

  const agents = all(db, 'SELECT id, name, last_seen_at, revoked_at FROM agents ORDER BY created_at DESC');
  const live = agents.filter((a) => !a.revoked_at);
  const online = live.filter((a) => a.last_seen_at && now - Date.parse(String(a.last_seen_at)) <= onlineMs).length;
  const agentSummaries = agents.map((a) => ({
    id: String(a.id),
    name: String(a.name),
    status: a.revoked_at ? 'REVOKED' : a.last_seen_at && now - Date.parse(String(a.last_seen_at)) <= onlineMs ? 'ONLINE' : 'OFFLINE',
  }));

  return {
    totals: { executions: total, passed: verdicts.PASS ?? 0, operational_errors: verdicts.OPERATIONAL_ERROR ?? 0, failed_checks: verdicts.STATUS_ASSERTION_FAILED ?? 0, not_evaluated: verdicts.NOT_EVALUATED ?? 0 },
    verdicts,
    findings: {
      confirmed_security_active: cat('SECURITY', true), confirmed_security_all_time: cat('SECURITY', false),
      unreviewed_drift_active: cat('DRIFT', true), unreviewed_drift_all_time: cat('DRIFT', false),
      by_class_active: all(db, `SELECT f.class, COUNT(*) AS n FROM findings f JOIN executions e ON e.execution_id = f.execution_id WHERE ${m2} AND ${ACTIVE} GROUP BY f.class`, p2)
        .reduce<Record<string, number>>((a, r) => { a[String(r.class)] = num(r.n); return a; }, {}),
    },
    agents: { total: live.length, online, revoked: agents.length - live.length, items: agentSummaries },
    recent_runs: listRuns(db, { mode, limit: '8' }),
    latest_run: listRuns(db, { mode, limit: '1' })[0] ?? null,
    targets: targets(db, mode),
    event_seq: maxSeq(db),
  };
}

// ------------------------------------------------------------------------------------------------ agents / targets
export function listAgents(db: Db, onlineMs: number, now = Date.now()): Row[] {
  return all(db, `SELECT a.id, a.name, a.created_at, a.created_by, a.revoked_at, a.last_seen_at,
    (SELECT COUNT(*) FROM runs r WHERE r.agent_id = a.id) AS runs, (SELECT MAX(r.received_at) FROM runs r WHERE r.agent_id = a.id) AS last_run_at FROM agents a ORDER BY a.created_at DESC`)
    .map((a) => ({ ...a, status: a.revoked_at ? 'REVOKED' : a.last_seen_at && now - Date.parse(String(a.last_seen_at)) <= onlineMs ? 'ONLINE' : 'OFFLINE', runs: num(a.runs) }));
}

/** Target health is derived ONLY from the most recent run against each target: did the agent actually get responses? */
export function targets(db: Db, mode: unknown = 'all'): Row[] {
  const p: Params = []; const m = modeClause(mode, 'r.mode', p);
  const rows = all(db, `SELECT r.agent_id, ag.name AS agent_name, r.target_origin, r.target_meta, r.run_id, r.received_at, r.mode,
    (SELECT COUNT(*) FROM executions e WHERE e.run_id = r.run_id) AS executions,
    (SELECT COUNT(*) FROM executions e WHERE e.run_id = r.run_id AND e.http_status IS NULL) AS no_response
    FROM runs r JOIN agents ag ON ag.id = r.agent_id
    WHERE ${m} AND r.target_origin IS NOT NULL AND r.rowid = (SELECT r2.rowid FROM runs r2 WHERE r2.agent_id = r.agent_id AND r2.target_origin = r.target_origin AND r2.mode = r.mode ORDER BY r2.received_at DESC, r2.rowid DESC LIMIT 1)
    ORDER BY r.received_at DESC`, p);
  return rows.map((r) => {
    const n = num(r.executions); const none = num(r.no_response);
    return { ...r, target_meta: json(r.target_meta), executions: n, no_response: none, health: n > 0 && none === n ? 'UNREACHABLE' : none > 0 ? 'DEGRADED' : 'REACHABLE' };
  });
}

// ------------------------------------------------------------------------------------------------ system
export function systemCounts(db: Db): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of ['agents', 'runs', 'executions', 'findings', 'evidence', 'events']) out[t] = num(one(db, `SELECT COUNT(*) AS n FROM ${t}`)?.n);
  return out;
}
export const eventRange = (db: Db): { min: number; max: number } => ({ min: minSeq(db), max: maxSeq(db) });
