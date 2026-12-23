// SQLite access (node:sqlite, built into Node >= 22.5, so no native add-on to compile) and forward-only migrations.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type Db = DatabaseSync;

export interface Migration { id: number; name: string; sql: string }

export const MIGRATIONS: Migration[] = [
  {
    id: 1, name: 'init',
    sql: `
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE TABLE sessions (
  id_hash      TEXT PRIMARY KEY,                -- sha256 of the cookie value; the raw value is never stored
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE agents (
  id           TEXT PRIMARY KEY,                -- public identifier, also embedded in the token
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL,                   -- sha256 of the token secret; the token itself is shown once and never stored
  created_at   TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  revoked_at   TEXT,
  last_seen_at TEXT
);
CREATE UNIQUE INDEX idx_agents_name_active ON agents(name) WHERE revoked_at IS NULL;

CREATE TABLE runs (
  run_id             TEXT PRIMARY KEY,
  agent_id           TEXT NOT NULL REFERENCES agents(id),
  run_label          TEXT NOT NULL,
  mode               TEXT NOT NULL CHECK (mode IN ('run','benchmark')),
  started_at         TEXT NOT NULL,
  finished_at        TEXT NOT NULL,
  received_at        TEXT NOT NULL,
  config_fingerprint TEXT NOT NULL,
  policy_fingerprint TEXT NOT NULL,
  engine_revision    TEXT NOT NULL,
  engine_fingerprint TEXT NOT NULL,
  evidence_key_id    TEXT NOT NULL,
  target_origin      TEXT,
  target_meta        TEXT,                      -- JSON {serializer, added_fields[]} or NULL
  payload_sha256     TEXT NOT NULL,             -- idempotency: same run_id + same payload => same receipt
  execution_count    INTEGER NOT NULL,
  finding_count      INTEGER NOT NULL
);
CREATE INDEX idx_runs_agent_received ON runs(agent_id, received_at DESC);

CREATE TABLE executions (
  execution_id     TEXT PRIMARY KEY,
  run_id           TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  agent_id         TEXT NOT NULL REFERENCES agents(id),
  execution_key    TEXT NOT NULL,
  external_ref     TEXT,
  endpoint_id      TEXT NOT NULL,
  identity         TEXT NOT NULL,
  path             TEXT NOT NULL,
  expected_status  INTEGER NOT NULL,
  http_status      INTEGER,
  started_at       TEXT NOT NULL,
  duration_ms      INTEGER NOT NULL,
  status_result    TEXT NOT NULL,
  bola_result      TEXT NOT NULL,
  bopla_outcome    TEXT NOT NULL,
  verdict          TEXT NOT NULL,
  exit_code        INTEGER NOT NULL,
  operational_code TEXT,
  finding_count    INTEGER NOT NULL DEFAULT 0,
  result_json      TEXT NOT NULL                -- the contract-validated, already-redacted result (never a response body)
);
CREATE INDEX idx_exec_run ON executions(run_id);
CREATE INDEX idx_exec_started ON executions(started_at DESC);
CREATE INDEX idx_exec_verdict ON executions(verdict);
CREATE INDEX idx_exec_identity_path ON executions(identity, path);

CREATE TABLE findings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  finding_key   TEXT NOT NULL,                  -- stable across runs: same agent/identity/endpoint/class/property
  execution_id  TEXT NOT NULL REFERENCES executions(execution_id) ON DELETE CASCADE,
  run_id        TEXT NOT NULL,
  agent_id      TEXT NOT NULL,
  class         TEXT NOT NULL,
  category      TEXT NOT NULL CHECK (category IN ('SECURITY','DRIFT','CHECK_FAILURE','OPERATIONAL')),
  severity      TEXT NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM','REVIEW','INFO')),
  identity      TEXT NOT NULL,
  endpoint_id   TEXT NOT NULL,
  path          TEXT NOT NULL,
  property_path TEXT NOT NULL,                  -- '' for non-property findings (BFLA, BOLA, status, operational)
  policy_state  TEXT,
  presence      TEXT,
  explanation   TEXT NOT NULL,
  mode          TEXT NOT NULL,
  target_origin TEXT,
  api_version   TEXT,
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_findings_unique ON findings(execution_id, class, property_path);
CREATE INDEX idx_findings_key ON findings(finding_key, id DESC);
CREATE INDEX idx_findings_class ON findings(class);
CREATE INDEX idx_findings_created ON findings(created_at DESC);

CREATE TABLE evidence (
  finding_id    INTEGER PRIMARY KEY REFERENCES findings(id) ON DELETE CASCADE,
  evidence_json TEXT NOT NULL                   -- FindingEvidence: metadata + keyed fingerprint, never the value
);

CREATE TABLE events (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT, -- the SSE id; strictly increasing, never reused (AUTOINCREMENT)
  uid        TEXT NOT NULL UNIQUE,
  type       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  payload    TEXT NOT NULL
);
`,
  },
  {
    id: 2, name: 'review_decisions',
    sql: `
-- Append-only decision log. The CURRENT decision for a field is the newest row for (policy_key, property_path);
-- older rows are the history and can never be edited (trigger) - a changed mind is a NEW row.
CREATE TABLE review_decisions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  policy_key    TEXT NOT NULL,                  -- "<identity>|<path>", the key used by the agent's policy file
  property_path TEXT NOT NULL,
  decision      TEXT NOT NULL CHECK (decision IN ('ALLOW','BLOCK','WAIVE')),
  reviewer      TEXT NOT NULL,                  -- dashboard username, taken from the session, never from the request body
  note          TEXT NOT NULL DEFAULT '',
  decided_at    TEXT NOT NULL,
  expires_at    TEXT,                           -- WAIVE only: after this the field returns to the queue
  finding_id    INTEGER                         -- the drift finding the reviewer was looking at (informational)
);
CREATE INDEX idx_review_current ON review_decisions(policy_key, property_path, id DESC);
CREATE TRIGGER review_decisions_no_update BEFORE UPDATE ON review_decisions BEGIN SELECT RAISE(ABORT, 'review_decisions is append-only'); END;
`,
  },
  {
    id: 3, name: 'user_roles',
    sql: `
-- Role-based access for hosted demo reviewer accounts (admin vs limited reviewer).
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('admin','reviewer'));
`,
  },
];

const checksum = (s: string) => createHash('sha256').update(s).digest('hex');

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  // The database holds token/session hashes and finding metadata: owner-only (SQLite gives -wal/-shm the same mode). No-op on Windows.
  if (path !== ':memory:') { try { chmodSync(path, 0o600); } catch { /* best effort */ } }
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  return db;
}

/** Applies pending migrations in order, each in its own transaction. Refuses to run if an applied migration was edited. */
export function migrate(db: Db, migrations: Migration[] = MIGRATIONS): number[] {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const applied = new Map((db.prepare('SELECT id, checksum FROM schema_migrations').all() as { id: number; checksum: string }[]).map((r) => [r.id, r.checksum]));
  const ran: number[] = [];
  for (const m of [...migrations].sort((a, b) => a.id - b.id)) {
    const have = applied.get(m.id);
    if (have !== undefined) {
      if (have !== checksum(m.sql)) throw new Error(`migration ${m.id} (${m.name}) was modified after being applied; refusing to start`);
      continue;
    }
    tx(db, () => {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (id, name, checksum, applied_at) VALUES (?, ?, ?, ?)').run(m.id, m.name, checksum(m.sql), new Date().toISOString());
    });
    ran.push(m.id);
  }
  return ran;
}

export function schemaVersion(db: Db): number {
  const r = db.prepare('SELECT MAX(id) AS v FROM schema_migrations').get() as { v: number | null } | undefined;
  return r?.v ?? 0;
}

/** Runs fn inside BEGIN IMMEDIATE ... COMMIT; rolls back on any throw. Not re-entrant. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
}

/** Deletes ALL data (keeps schema and dashboard users). Used by the documented reset script only. */
export function resetData(db: Db, opts: { keepAgents: boolean }): void {
  tx(db, () => {
    for (const t of ['evidence', 'findings', 'executions', 'runs', 'events', 'review_decisions']) db.exec(`DELETE FROM ${t}`);
    if (!opts.keepAgents) db.exec('DELETE FROM agents');
    db.exec("DELETE FROM sqlite_sequence WHERE name IN ('findings','events','review_decisions')");
  });
}
