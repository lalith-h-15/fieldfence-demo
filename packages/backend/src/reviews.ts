// Review queue: a human decides what to do with every field the engine reported as UNREVIEWED drift.
//   ALLOW -> the field becomes part of the role's allow-list      (agent applies it: drift disappears)
//   BLOCK -> the field becomes part of the role's deny-list       (agent applies it: the same field is now a CONFIRMED breach and fails CI)
//   WAIVE -> accepted for now, optionally until a date; changes no policy and never touches the engine
// Every decision is an immutable row (who, what, when, why). The backend never edits an agent's policy by itself:
// agents fetch `policyOverrides()` (or an operator exports it) and the frozen engine does the deciding.
import type { PolicyOverrides, ReviewDecision } from '@fieldfence/contract';
import { PROPERTY_PATH_RE, REVIEW_DECISIONS } from '@fieldfence/contract';
import type { Db } from './db';
import { tx } from './db';
import { appendEvent } from './events';
import { HttpError } from './errors';

type Row = Record<string, unknown>;
const ACTIVE_DRIFT = `f.class = 'UNREVIEWED_DRIFT' AND f.execution_id = (SELECT e2.execution_id FROM executions e2 WHERE e2.agent_id = f.agent_id AND e2.execution_key = e.execution_key ORDER BY e2.started_at DESC, e2.rowid DESC LIMIT 1)`;
const MODE_RUN = `f.mode = 'run'`;

export interface QueueItem {
  policy_key: string; identity: string; path: string; property_path: string;
  finding_id: number; first_seen: string; last_seen: string; occurrences: number;
  status: 'PENDING' | 'ALLOWED' | 'BLOCKED' | 'WAIVED';
  decision: Row | null;
}

const currentDecision = (db: Db, key: string, prop: string): Row | null =>
  (db.prepare('SELECT * FROM review_decisions WHERE policy_key = ? AND property_path = ? ORDER BY id DESC LIMIT 1').get(key, prop) as Row | undefined) ?? null;

function statusOf(d: Row | null, now: number): QueueItem['status'] {
  if (!d) return 'PENDING';
  if (d.decision === 'ALLOW') return 'ALLOWED';
  if (d.decision === 'BLOCK') return 'BLOCKED';
  const exp = typeof d.expires_at === 'string' ? Date.parse(d.expires_at) : NaN;
  return Number.isFinite(exp) && exp <= now ? 'PENDING' : 'WAIVED'; // an expired waiver returns to the queue
}

/** Active drift (live runs only), one row per (identity, endpoint path, property), newest finding as representative. */
export function reviewQueue(db: Db, now = Date.now()): { items: QueueItem[]; counts: Record<string, number> } {
  const rows = db.prepare(`
    SELECT COALESCE(json_extract(e.result_json, '$.policy_key'), f.identity || '|' || f.path) AS policy_key, f.identity, f.path, f.property_path, MAX(f.id) AS finding_id, MIN(f.created_at) AS first_seen, MAX(f.created_at) AS last_seen, COUNT(*) AS occurrences
    FROM findings f JOIN executions e ON e.execution_id = f.execution_id
    WHERE ${MODE_RUN} AND ${ACTIVE_DRIFT} GROUP BY COALESCE(json_extract(e.result_json, '$.policy_key'), f.identity || '|' || f.path), f.property_path ORDER BY MAX(f.id) DESC LIMIT 500`).all() as Row[];
  const items = rows.map((r): QueueItem => {
    const policy_key = String(r.policy_key); const decision = currentDecision(db, policy_key, String(r.property_path));
    return { policy_key, identity: String(r.identity), path: String(r.path), property_path: String(r.property_path), finding_id: Number(r.finding_id),
      first_seen: String(r.first_seen), last_seen: String(r.last_seen), occurrences: Number(r.occurrences), status: statusOf(decision, now), decision };
  });
  const counts: Record<string, number> = { PENDING: 0, ALLOWED: 0, BLOCKED: 0, WAIVED: 0 };
  for (const i of items) counts[i.status] = (counts[i.status] ?? 0) + 1;
  return { items, counts };
}

export interface DecisionInput { finding_id: unknown; decision: unknown; note?: unknown; expires_at?: unknown }

/** Records one decision. The field is identified by a drift FINDING, never by free text, so a reviewer can only decide about fields the engine actually saw. */
export function recordDecision(db: Db, input: DecisionInput, reviewer: string, now = new Date()): Row {
  const fid = Number(input.finding_id);
  if (!Number.isInteger(fid) || fid < 1) throw new HttpError(400, 'INVALID_REQUEST', 'finding_id must be a positive integer.');
  if (typeof input.decision !== 'string' || !(REVIEW_DECISIONS as readonly string[]).includes(input.decision)) throw new HttpError(400, 'INVALID_REQUEST', 'decision must be ALLOW, BLOCK or WAIVE.');
  const decision = input.decision as ReviewDecision;
  const note = input.note === undefined ? '' : input.note;
  if (typeof note !== 'string' || note.length > 500) throw new HttpError(400, 'INVALID_REQUEST', 'note must be text of at most 500 characters.');
  if (decision !== 'ALLOW' && note.trim().length < 3) throw new HttpError(400, 'NOTE_REQUIRED', 'A BLOCK or WAIVE needs a short reason (3+ characters) so the history explains itself.');
  let expires: string | null = null;
  if (input.expires_at !== undefined && input.expires_at !== null) {
    if (decision !== 'WAIVE') throw new HttpError(400, 'INVALID_REQUEST', 'expires_at only applies to WAIVE.');
    const t = typeof input.expires_at === 'string' ? Date.parse(input.expires_at) : NaN;
    if (!Number.isFinite(t) || t <= now.getTime() || t > now.getTime() + 365 * 86400_000) throw new HttpError(400, 'INVALID_REQUEST', 'expires_at must be a future ISO date within one year.');
    expires = new Date(t).toISOString();
  }
  const f = db.prepare(`SELECT f.id, f.class, f.identity, f.path, f.property_path, COALESCE(json_extract(e.result_json, '$.policy_key'), f.identity || '|' || f.path) AS policy_key
    FROM findings f JOIN executions e ON e.execution_id = f.execution_id WHERE f.id = ?`).get(fid) as Row | undefined;
  if (!f) throw new HttpError(404, 'NOT_FOUND', 'No such finding.');
  if (f.class !== 'UNREVIEWED_DRIFT') throw new HttpError(409, 'NOT_REVIEWABLE', 'Only unreviewed drift can be reviewed; confirmed breaches are fixed in the API, not waived here.');
  const prop = String(f.property_path);
  if (!PROPERTY_PATH_RE.test(prop)) throw new HttpError(422, 'UNSUPPORTED_PROPERTY', 'This property path cannot be expressed as a policy rule (for example an array container); review it by editing the policy file.');
  const key = String(f.policy_key);
  return tx(db, () => {
    const r = db.prepare('INSERT INTO review_decisions (policy_key, property_path, decision, reviewer, note, decided_at, expires_at, finding_id) VALUES (?,?,?,?,?,?,?,?)')
      .run(key, prop, decision, reviewer, note.trim(), now.toISOString(), expires, fid);
    const id = Number(r.lastInsertRowid);
    appendEvent(db, 'review.decided', { decision_id: id, policy_key: key, property_path: prop, decision, reviewer });
    return db.prepare('SELECT * FROM review_decisions WHERE id = ?').get(id) as Row;
  });
}

export function reviewHistory(db: Db, q: { limit?: unknown; offset?: unknown; policy_key?: unknown; property_path?: unknown }): { items: Row[]; total: number } {
  const w: string[] = []; const p: (string | number)[] = [];
  if (typeof q.policy_key === 'string') { w.push('policy_key = ?'); p.push(q.policy_key); }
  if (typeof q.property_path === 'string') { w.push('property_path = ?'); p.push(q.property_path); }
  const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
  const limit = Math.min(Math.max(Number.parseInt(String(q.limit ?? 50), 10) || 50, 1), 200);
  const offset = Math.max(Number.parseInt(String(q.offset ?? 0), 10) || 0, 0);
  const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM review_decisions ${where}`).get(...p) as { n: number }).n);
  return { items: db.prepare(`SELECT * FROM review_decisions ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...p, limit, offset) as Row[], total };
}

/** Current ALLOW/BLOCK decisions as additions to a policy file. WAIVE changes nothing. */
export function policyOverrides(db: Db, now = new Date()): PolicyOverrides {
  const rows = db.prepare(`SELECT d.policy_key, d.property_path, d.decision FROM review_decisions d
    WHERE d.id = (SELECT MAX(d2.id) FROM review_decisions d2 WHERE d2.policy_key = d.policy_key AND d2.property_path = d.property_path)
    AND d.decision IN ('ALLOW','BLOCK') ORDER BY d.policy_key, d.property_path`).all() as { policy_key: string; property_path: string; decision: string }[];
  const rules: PolicyOverrides['rules'] = {};
  for (const r of rows) {
    const rule = (rules[r.policy_key] ??= { allow: [], deny: [] });
    (r.decision === 'ALLOW' ? rule.allow : rule.deny).push(r.property_path);
  }
  return { revision: 1, generated_at: now.toISOString(), decision_count: rows.length, rules };
}
