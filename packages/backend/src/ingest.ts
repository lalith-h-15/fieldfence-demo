// Persists one validated RunSubmission atomically: run + executions + findings + evidence + events, or nothing.
import type { ExecutionResult, RunSubmission } from '@fieldfence/contract';
import { tx } from './db';
import type { Db } from './db';
import { HttpError } from './errors';
import { appendEvent, pruneEvents } from './events';
import { deriveFindings } from './findings';
import type { DerivedFinding } from './findings';

export interface Receipt {
  run_id: string; duplicate: boolean; executions: number; findings: number; event_seq: number | null;
}

const MAX_FINDING_EVENTS = 100; // per run; the run.ingested event always carries the totals

function apiVersion(sub: RunSubmission, r: ExecutionResult): string | null {
  const m = r.external_ref ? /_(v[0-9]+)$/.exec(r.external_ref) : null;
  if (m) return m[1]!;
  const meta = sub.run.target_meta;
  if (!meta) return null;
  return meta.serializer + (meta.added_fields.length ? ` +${meta.added_fields.join(',')}` : '');
}

export function ingestRun(db: Db, retention: number, agent: { id: string; name: string }, sub: RunSubmission, payloadSha: string): Receipt {
  const { run, results } = sub;
  return tx(db, () => {
    const existing = db.prepare('SELECT agent_id, payload_sha256, execution_count, finding_count FROM runs WHERE run_id = ?').get(run.run_id) as
      { agent_id: string; payload_sha256: string; execution_count: number; finding_count: number } | undefined;
    if (existing) {
      // Same agent + same bytes => idempotent replay (no new rows, no new events). Anything else is a conflict, and the
      // message is identical for "another agent owns it" and "different payload" so it reveals nothing about other agents.
      if (existing.agent_id === agent.id && existing.payload_sha256 === payloadSha) {
        return { run_id: run.run_id, duplicate: true, executions: existing.execution_count, findings: existing.finding_count, event_seq: null };
      }
      throw new HttpError(409, 'RUN_ID_CONFLICT', 'A run with this run_id already exists and cannot be replaced.');
    }

    const derived: { r: ExecutionResult; f: DerivedFinding[] }[] = results.map((r) => ({ r, f: deriveFindings(agent.id, r) }));
    const totalFindings = derived.reduce((n, d) => n + d.f.length, 0);
    const now = new Date().toISOString();

    db.prepare(`INSERT INTO runs (run_id, agent_id, run_label, mode, started_at, finished_at, received_at, config_fingerprint, policy_fingerprint,
      engine_revision, engine_fingerprint, evidence_key_id, target_origin, target_meta, payload_sha256, execution_count, finding_count)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      run.run_id, agent.id, run.run_label, run.mode, run.started_at, run.finished_at, now, run.config_fingerprint, run.policy_fingerprint,
      run.engine_revision, run.engine_fingerprint, run.evidence_key_id, run.target_origin ?? null, run.target_meta ? JSON.stringify(run.target_meta) : null,
      payloadSha, results.length, totalFindings);

    const insExec = db.prepare(`INSERT INTO executions (execution_id, run_id, agent_id, execution_key, external_ref, endpoint_id, identity, path,
      expected_status, http_status, started_at, duration_ms, status_result, bola_result, bopla_outcome, verdict, exit_code, operational_code, finding_count, result_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insFind = db.prepare(`INSERT INTO findings (finding_key, execution_id, run_id, agent_id, class, category, severity, identity, endpoint_id, path,
      property_path, policy_state, presence, explanation, mode, target_origin, api_version, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insEv = db.prepare('INSERT INTO evidence (finding_id, evidence_json) VALUES (?, ?)');

    const created: { id: number; f: DerivedFinding; execution_id: string }[] = [];
    for (const { r, f } of derived) {
      try {
        insExec.run(r.execution_id, run.run_id, agent.id, r.execution_key, r.external_ref, r.endpoint_id, r.identity, r.path, r.expected_status, r.http.status,
          r.started_at, r.duration_ms, r.status_result, r.bola_result, r.bopla.outcome, r.verdict, r.exit_code, r.operational_error?.code ?? null, f.length, JSON.stringify(r));
      } catch (e) {
        if (/UNIQUE|constraint/i.test(String((e as Error).message))) throw new HttpError(409, 'EXECUTION_ID_CONFLICT', 'An execution_id in this run already exists.');
        throw e;
      }
      for (const d of f) {
        const res = insFind.run(d.finding_key, r.execution_id, run.run_id, agent.id, d.class, d.category, d.severity, d.identity, d.endpoint_id, d.path,
          d.property_path, d.policy_state, d.presence, d.explanation, run.mode, run.target_origin ?? null, apiVersion(sub, r), now);
        const id = Number(res.lastInsertRowid);
        if (d.evidence) insEv.run(id, JSON.stringify(d.evidence));
        created.push({ id, f: d, execution_id: r.execution_id });
      }
    }

    db.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').run(now, agent.id);

    // ---- events, written in the SAME transaction as the data they describe ----
    const verdicts: Record<string, number> = {};
    for (const r of results) verdicts[r.verdict] = (verdicts[r.verdict] ?? 0) + 1;
    const byClass: Record<string, number> = {};
    for (const c of created) byClass[c.f.class] = (byClass[c.f.class] ?? 0) + 1;
    const seq = appendEvent(db, 'run.ingested', {
      run_id: run.run_id, agent_id: agent.id, agent_name: agent.name, mode: run.mode, run_label: run.run_label, target_origin: run.target_origin ?? null,
      started_at: run.started_at, finished_at: run.finished_at, executions: results.length, findings: totalFindings, verdicts, finding_classes: byClass,
    });
    for (const c of created.slice(0, MAX_FINDING_EVENTS)) {
      appendEvent(db, 'finding.created', {
        finding_id: c.id, run_id: run.run_id, execution_id: c.execution_id, class: c.f.class, category: c.f.category, severity: c.f.severity,
        identity: c.f.identity, path: c.f.path, property_path: c.f.property_path, mode: run.mode,
      });
    }
    pruneEvents(db, retention);
    return { run_id: run.run_id, duplicate: false, executions: results.length, findings: totalFindings, event_seq: seq };
  });
}
