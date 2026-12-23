import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, loadConfig, redactedConfig } from '../src/config';
import { MIGRATIONS, migrate, openDb, resetData, schemaVersion, tx } from '../src/db';
import { appendEvent, eventsAfter, maxSeq, pruneEvents } from '../src/events';
import { ADMIN_PASS, BREACH, buildSubmission, count, startBackend, submit } from './fixtures';

const tmp = () => mkdtempSync(join(tmpdir(), 'ff-db-'));

test('config: defaults are safe (loopback bind, no cross-origin, no password)', () => {
  const c = loadConfig({});
  assert.equal(c.host, '127.0.0.1'); assert.deepEqual(c.allowedOrigins, []); assert.equal(c.adminPassword, undefined); assert.equal(c.port, 4200);
});
test('config: invalid values are rejected at startup', () => {
  for (const env of [{ FIELDFENCE_PORT: '99999' }, { FIELDFENCE_PORT: 'abc' }, { FIELDFENCE_ADMIN_PASSWORD: 'short' }, { FIELDFENCE_ADMIN_PASSWORD: 'password' + '1234' }, { FIELDFENCE_ADMIN_PASSWORD: 'changeme' },
    { FIELDFENCE_ALLOWED_ORIGINS: '*' }, { FIELDFENCE_ALLOWED_ORIGINS: 'http://a.com/path' }, { FIELDFENCE_ALLOWED_ORIGINS: 'not a url' }, { FIELDFENCE_COOKIE_SECURE: 'maybe' }, { FIELDFENCE_SESSION_TTL_HOURS: '-1' }, { FIELDFENCE_ADMIN_USERNAME: 'a b' }]) {
    assert.throws(() => loadConfig(env), ConfigError, JSON.stringify(env));
  }
});
test('config: origins are parsed; secrets are redacted from the displayed configuration', () => {
  const c = loadConfig({ FIELDFENCE_ALLOWED_ORIGINS: 'http://10.0.0.2:4200, http://10.0.0.3:4200', FIELDFENCE_ADMIN_PASSWORD: ADMIN_PASS });
  assert.deepEqual(c.allowedOrigins, ['http://10.0.0.2:4200', 'http://10.0.0.3:4200']);
  const shown = JSON.stringify(redactedConfig(c)); assert.ok(!shown.includes(ADMIN_PASS)); assert.match(shown, /"admin_bootstrap_password_configured":true/);
});

test('migrations: fresh DB migrates, is idempotent, and creates the documented tables and indexes', () => {
  const db = openDb(':memory:');
  assert.deepEqual(migrate(db), MIGRATIONS.map((m) => m.id)); assert.deepEqual(migrate(db), []); assert.equal(schemaVersion(db), MIGRATIONS.length);
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
  for (const t of ['users', 'sessions', 'agents', 'runs', 'executions', 'findings', 'evidence', 'events', 'review_decisions', 'schema_migrations']) assert.ok(names.includes(t), t);
  const idx = (db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as { name: string }[]).map((r) => r.name);
  for (const i of ['idx_exec_run', 'idx_findings_key', 'idx_findings_unique', 'idx_runs_agent_received', 'idx_review_current']) assert.ok(idx.includes(i), i);
  assert.equal((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
});
test('migrations: editing an applied migration is detected and startup is refused', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.throws(() => migrate(db, [{ ...MIGRATIONS[0]!, sql: MIGRATIONS[0]!.sql + '\n-- tampered' }]), /modified after being applied/);
});
test('migrations: a failing migration rolls back completely and is not recorded', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.throws(() => migrate(db, [...MIGRATIONS, { id: MIGRATIONS.length + 1, name: 'bad', sql: 'CREATE TABLE ok_table (a); CREATE TABLE ok_table (a);' }]));
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='ok_table'").get(), undefined, 'partial DDL must be rolled back');
});
test('migrations: a v2 migration upgrades an existing populated DB without losing data', () => {
  const dir = tmp(); const p = join(dir, 'a.db');
  try {
    let db = openDb(p); migrate(db); db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES ('u','h','t')").run(); db.close();
    db = openDb(p);
    assert.deepEqual(migrate(db, [...MIGRATIONS, { id: MIGRATIONS.length + 1, name: 'add_col', sql: 'ALTER TABLE users ADD COLUMN note TEXT' }]), [MIGRATIONS.length + 1]);
    assert.equal((db.prepare('SELECT username FROM users').get() as { username: string }).username, 'u'); db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('tx: rolls back on error', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.throws(() => tx(db, () => { db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES ('x','h','t')").run(); throw new Error('x'); }));
  assert.equal((db.prepare('SELECT COUNT(*) n FROM users').get() as { n: number }).n, 0);
});

test('PERSISTENCE: data, agents, users and event sequence survive a backend restart', async () => {
  const dir = tmp();
  let b = await startBackend({ dir, keepDir: true });
  try {
    const sub = await buildSubmission('persist-1', BREACH);
    assert.equal((await submit(b, sub)).status, 201);
    const seq = maxSeq(b.db); const token = b.agent.token; const agentId = b.agent.agentId;
    await b.stop();
    b = await startBackend({ dir, keepDir: true });
    assert.equal(count(b.db, 'runs'), 1); assert.equal(count(b.db, 'findings'), 1); assert.equal(count(b.db, 'evidence'), 1);
    assert.equal(maxSeq(b.db), seq, 'event sequence persisted');
    assert.equal(b.agent.agentId, agentId, 'the agent was not re-created');
    assert.equal((await submit(b, await buildSubmission('persist-2', BREACH), {}, token)).status, 201, 'the SAME token still authenticates after restart');
    assert.equal((await submit(b, sub, {}, token)).status, 200, 'and replaying the pre-restart run is still recognised as a duplicate');
    assert.ok(maxSeq(b.db) > seq, 'sequence continues, never restarts');
  } finally { await b.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('events: strictly increasing, ids never reused, prune keeps only the newest N', () => {
  const db = openDb(':memory:'); migrate(db);
  const seqs = Array.from({ length: 10 }, (_, i) => appendEvent(db, 'agent.created', { i }));
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(pruneEvents(db, 4), 6); assert.deepEqual(eventsAfter(db, 0, 100).map((e) => e.seq), [7, 8, 9, 10]);
  assert.equal(appendEvent(db, 'agent.created', {}), 11, 'AUTOINCREMENT: pruned ids are never reused');
  assert.equal(eventsAfter(db, 8, 100).length, 3); assert.equal(eventsAfter(db, 0, 2).length, 2);
});

test('reset: removes data, keeps schema and dashboard users; --keep-agents keeps agents', async () => {
  const b = await startBackend();
  try {
    await submit(b, await buildSubmission('reset-1', BREACH));
    resetData(b.db, { keepAgents: true });
    for (const t of ['runs', 'executions', 'findings', 'evidence', 'events']) assert.equal(count(b.db, t), 0, t);
    assert.equal(count(b.db, 'agents'), 1); assert.equal(count(b.db, 'users'), 1);
    resetData(b.db, { keepAgents: false }); assert.equal(count(b.db, 'agents'), 0);
    assert.equal(appendEvent(b.db, 'agent.created', {}), 1, 'sequence restarts after a full reset');
  } finally { await b.stop(); }
});
test('config: a wildcard origin is rejected explicitly (not only as an unparseable URL)', () => {
  assert.throws(() => loadConfig({ FIELDFENCE_ALLOWED_ORIGINS: '*' }), /must not be a wildcard/);
  assert.throws(() => loadConfig({ FIELDFENCE_ALLOWED_ORIGINS: 'http://a.test:1, *' }), /must not be a wildcard/);
});
