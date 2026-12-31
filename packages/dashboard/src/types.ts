// Shapes returned by the FieldFence backend (/api/v1). Everything shown in the UI comes from these; nothing is synthesised client-side.
export type Mode = 'run' | 'benchmark' | 'all';
export type Category = 'SECURITY' | 'DRIFT' | 'CHECK_FAILURE' | 'OPERATIONAL';
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'REVIEW' | 'INFO';

export interface Finding {
  id: number; finding_key: string; execution_id: string; run_id: string; agent_id: string; agent_name: string;
  class: string; category: Category; severity: Severity; identity: string; endpoint_id: string | null; path: string;
  property_path: string | null; policy_state: string | null; presence: string | null; explanation: string; mode: string;
  target_origin: string | null; api_version: string | null; created_at: string; http_status: number | null; active: boolean; occurrences: number;
  evidence?: { evidence_kind: string; property_path: string; decision: string; leaf_kinds: string[]; occurrences: number; value_types: string[]; max_value_length: number; fingerprint: { algorithm: string; key_id: string; digest: string }; preview: string | null } | null;
}
export interface Execution {
  execution_id: string; run_id: string; agent_id: string; agent_name: string; target_origin: string | null; run_label: string; mode: string;
  external_ref: string | null; endpoint_id: string | null; identity: string; path: string; expected_status: number; http_status: number | null;
  started_at: string; duration_ms: number | null; status_result: string; bola_result: string; bopla_outcome: string; verdict: string;
  exit_code: number; operational_code: string | null; finding_count: number;
  result?: unknown; findings?: Finding[];
}
export interface Run {
  run_id: string; agent_id: string; agent_name: string; run_label: string; mode: string; started_at: string; finished_at: string; received_at: string;
  target_origin: string | null; execution_count: number; finding_count: number; passed: number; operational_errors: number; security_findings: number; drift_findings: number;
}
export interface AgentSummary { id: string; name: string; status: 'ONLINE' | 'OFFLINE' | 'REVOKED' }
export interface Agent extends AgentSummary { created_at: string; created_by: string; revoked_at: string | null; last_seen_at: string | null; last_run_at: string | null; runs: number }
export interface Target { agent_id: string; agent_name: string; target_origin: string; target_meta: { serializer: string; added_fields: string[] } | null; run_id: string; received_at: string; mode: string; executions: number; no_response: number; health: 'REACHABLE' | 'DEGRADED' | 'UNREACHABLE' }
export interface Overview {
  totals: { executions: number; passed: number; operational_errors: number; failed_checks: number; not_evaluated: number };
  verdicts: Record<string, number>;
  findings: { confirmed_security_active: number; confirmed_security_all_time: number; unreviewed_drift_active: number; unreviewed_drift_all_time: number; by_class_active: Record<string, number> };
  agents: { total: number; online: number; revoked: number; items?: AgentSummary[] };
  recent_runs: Run[]; latest_run: Run | null; targets: Target[]; event_seq: number;
}
export interface SystemInfo {
  version: string; node: string; uptime_seconds: number; bind: { host: string; port: number; loopback_only: boolean };
  database: { schema_version: number; latest_migration: number; rows: Record<string, number>; event_range: { min: number; max: number } };
  sse: { connected_clients: number; max_clients: number; retention_events: number };
  config: Record<string, unknown>; warnings: string[];
}
export interface Page<T> { items: T[]; total: number }

export type ReviewStatus = 'PENDING' | 'ALLOWED' | 'BLOCKED' | 'WAIVED';
export interface ReviewDecisionRow { id: number; policy_key: string; property_path: string; decision: 'ALLOW' | 'BLOCK' | 'WAIVE'; reviewer: string; note: string; decided_at: string; expires_at: string | null; finding_id: number | null }
export interface ReviewItem { policy_key: string; identity: string; path: string; property_path: string; finding_id: number; first_seen: string; last_seen: string; occurrences: number; status: ReviewStatus; decision: ReviewDecisionRow | null }
export interface ReviewData { items: ReviewItem[]; counts: Record<ReviewStatus, number>; history: ReviewDecisionRow[] }
