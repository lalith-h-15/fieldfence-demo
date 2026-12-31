// Focused regression tests for hosted-demo reviewer provisioning, login validation, and RBAC.
// Uses isolated temporary SQLite databases and test-only credentials only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureAdmin, ensureReviewer } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { migrate, openDb } from '../src/db';
import { verifyPassword } from '../src/security';
import { ADMIN_PASS, get, login, post, startBackend } from './fixtures';

const REVIEWER_USER = 'reviewer';
const REVIEWER_PASS = 'Test-Only-Reviewer-Pass-9876!';

test('reviewer provisioning: creates account on first run, is idempotent on repeats, and never duplicates', async () => {
  const b = await startBackend();
  try {
    const first = await ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: REVIEWER_PASS });
    assert.equal(first, 'created');
    const second = await ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: REVIEWER_PASS });
    assert.equal(second, 'updated');
    const third = await ensureReviewer(b.db, b.cfg, { username: ` ${REVIEWER_USER} `, password: REVIEWER_PASS });
    assert.equal(third, 'updated');

    const rows = b.db.prepare('SELECT id, username, role, password_hash FROM users WHERE username = ?').all(REVIEWER_USER) as Array<{
      id: number; username: string; role: string; password_hash: string;
    }>;
    assert.equal(rows.length, 1, 'repeated provisioning must not create duplicate reviewer rows');
    assert.equal(rows[0]!.role, 'reviewer');
    assert.match(rows[0]!.password_hash, /^\$2[aby]\$\d\d\$/);
    assert.equal(await verifyPassword(REVIEWER_PASS, rows[0]!.password_hash), true);
    assert.equal(await verifyPassword('Wrong-Password-123!', rows[0]!.password_hash), false);
  } finally {
    await b.stop();
  }
});

test('reviewer provisioning: rejects missing/empty password, invalid username, and admin collision', async () => {
  const b = await startBackend();
  try {
    await assert.rejects(() => ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: '' }), /non-empty/);
    await assert.rejects(() => ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: '   ' }), /non-empty/);
    await assert.rejects(() => ensureReviewer(b.db, b.cfg, { username: 'bad user!', password: REVIEWER_PASS }), /3-40/);
    await assert.rejects(() => ensureReviewer(b.db, b.cfg, { username: b.cfg.adminUsername, password: REVIEWER_PASS }), /must not match/);
    // Ensure admin role was never altered by rejected collision attempt.
    const admin = b.db.prepare('SELECT role FROM users WHERE username = ?').get(b.cfg.adminUsername) as { role: string };
    assert.equal(admin.role, 'admin');
  } finally {
    await b.stop();
  }
});

test('reviewer provisioning: preserves password bytes exactly without trimming leading/trailing spaces', async () => {
  const spacedPass = '  Test-Only-Spaced-Pass-1234!  ';
  const b = await startBackend();
  try {
    await ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: spacedPass });
    const ok = await post(b.url, '/api/v1/auth/login', { username: REVIEWER_USER, password: spacedPass }, { 'x-fieldfence-csrf': '1' });
    assert.equal(ok.status, 200);
    const trimmed = await post(b.url, '/api/v1/auth/login', { username: REVIEWER_USER, password: spacedPass.trim() }, { 'x-fieldfence-csrf': '1' });
    assert.equal(trimmed.status, 401);
  } finally {
    await b.stop();
  }
});

test('reviewer provisioning: concurrent startup/provisioning attempts do not corrupt the reviewer account', async () => {
  const b = await startBackend();
  try {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: REVIEWER_PASS })),
    );
    assert.ok(results.every((r) => r === 'created' || r === 'updated'));
    assert.equal(results.filter((r) => r === 'created').length, 1);

    const rows = b.db.prepare('SELECT username, role, password_hash FROM users WHERE username = ?').all(REVIEWER_USER) as Array<{
      username: string; role: string; password_hash: string;
    }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.role, 'reviewer');
    assert.equal(await verifyPassword(REVIEWER_PASS, rows[0]!.password_hash), true);
  } finally {
    await b.stop();
  }
});

test('reviewer login: accepts valid credentials, rejects invalid/empty inputs, and never issues a session on failure', async () => {
  const b = await startBackend();
  try {
    await ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: REVIEWER_PASS });

    // Empty username / password
    for (const body of [{ username: '', password: REVIEWER_PASS }, { username: '   ', password: REVIEWER_PASS }, { username: REVIEWER_USER, password: '' }]) {
      const r = await post(b.url, '/api/v1/auth/login', body, { 'x-fieldfence-csrf': '1' });
      assert.equal(r.status, 400);
      assert.equal(r.headers.get('set-cookie'), null);
    }

    // Wrong password & wrong username return identical 401 with no session cookie
    const badPw = await post(b.url, '/api/v1/auth/login', { username: REVIEWER_USER, password: 'wrong-password-123' }, { 'x-fieldfence-csrf': '1' });
    const badUser = await post(b.url, '/api/v1/auth/login', { username: 'nonexistent', password: REVIEWER_PASS }, { 'x-fieldfence-csrf': '1' });
    assert.equal(badPw.status, 401);
    assert.equal(badUser.status, 401);
    assert.deepEqual(badPw.body, badUser.body);
    assert.equal(badPw.headers.get('set-cookie'), null);
    assert.equal(badUser.headers.get('set-cookie'), null);
    assert.equal((b.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, 0);

    // Valid reviewer credentials succeed and return role='reviewer'
    const ok = await post(b.url, '/api/v1/auth/login', { username: REVIEWER_USER, password: REVIEWER_PASS }, { 'x-fieldfence-csrf': '1' });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { user: { username: REVIEWER_USER, role: 'reviewer' } });
    assert.match(ok.headers.get('set-cookie') ?? '', /^ff_session=/);
  } finally {
    await b.stop();
  }
});

test('reviewer RBAC: reviewer can read dashboard APIs, cannot access admin-only endpoints', async () => {
  const b = await startBackend();
  try {
    await ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: REVIEWER_PASS });
    const s = await login(b, REVIEWER_USER, REVIEWER_PASS);

    // Intended reviewer dashboard APIs work
    assert.equal((await get(b.url, '/api/v1/auth/me', s.headers)).status, 200);
    assert.equal((await get(b.url, '/api/v1/overview', s.headers)).status, 200);
    assert.equal((await get(b.url, '/api/v1/findings', s.headers)).status, 200);
    assert.equal((await get(b.url, '/api/v1/executions', s.headers)).status, 200);
    assert.equal((await get(b.url, '/api/v1/reviews', s.headers)).status, 200);

    // Admin-only endpoints remain protected (403 Forbidden)
    assert.equal((await get(b.url, '/api/v1/agents', s.headers)).status, 403);
    assert.equal((await post(b.url, '/api/v1/agents', { name: 'forbidden-agent' }, s.headers)).status, 403);
    assert.equal((await post(b.url, '/api/v1/agents/ag_000000000000/revoke', {}, s.headers)).status, 403);
    assert.equal((await get(b.url, '/api/v1/system', s.headers)).status, 403);

    // Admin still has access to admin-only endpoints
    const adminSess = await login(b, 'admin', ADMIN_PASS);
    assert.equal((await get(b.url, '/api/v1/agents', adminSess.headers)).status, 200);
    assert.equal((await get(b.url, '/api/v1/system', adminSess.headers)).status, 200);
  } finally {
    await b.stop();
  }
});

test('reviewer overview: returns only non-sensitive agent summaries while /agents stays admin-only', async () => {
  const b = await startBackend();
  try {
    await ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: REVIEWER_PASS });
    const adminSess = await login(b, 'admin', ADMIN_PASS);
    const created = await post(b.url, '/api/v1/agents', { name: 'topology-agent' }, adminSess.headers);
    assert.equal(created.status, 201);

    const revSess = await login(b, REVIEWER_USER, REVIEWER_PASS);
    const ov = await get(b.url, '/api/v1/overview', revSess.headers);
    assert.equal(ov.status, 200);
    const body = ov.body as { agents: { total: number; items: Array<Record<string, unknown>> } };
    assert.ok(body.agents.total >= 2);
    assert.equal(body.agents.items.length, body.agents.total);
    for (const item of body.agents.items) {
      assert.deepEqual(Object.keys(item).sort(), ['id', 'name', 'status']);
    }
    const added = body.agents.items.find((a) => a.name === 'topology-agent');
    assert.ok(added, 'created agent should appear in overview agents.items');
    assert.equal(added.status, 'OFFLINE');
    assert.equal((await get(b.url, '/api/v1/agents', revSess.headers)).status, 403);
    assert.equal((await get(b.url, '/api/v1/agents', adminSess.headers)).status, 200);
  } finally {
    await b.stop();
  }
});

test('reviewer persistence: credentials survive restart and reprovisioning against the same DB file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-rev-'));
  const dbPath = join(dir, 'ff.db');
  try {
    // First startup
    let b = await startBackend({ dir, keepDir: true });
    assert.equal(await ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: REVIEWER_PASS }), 'created');
    await b.stop();

    // Second startup (restart) + reprovision
    b = await startBackend({ dir, keepDir: true });
    assert.equal(await ensureReviewer(b.db, b.cfg, { username: REVIEWER_USER, password: REVIEWER_PASS }), 'updated');
    const s = await login(b, REVIEWER_USER, REVIEWER_PASS);
    const me = await get(b.url, '/api/v1/auth/me', s.headers);
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, { user: { username: REVIEWER_USER, role: 'reviewer' } });
    await b.stop();

    // Third startup directly via openDb/migrate/ensureAdmin/ensureReviewer (hosted-server order)
    const cfg = loadConfig({ FIELDFENCE_DB_PATH: dbPath, FIELDFENCE_ADMIN_PASSWORD: ADMIN_PASS, FIELDFENCE_BCRYPT_COST: '4' });
    const db = openDb(dbPath);
    try {
      migrate(db);
      await ensureAdmin(db, cfg);
      assert.equal(await ensureReviewer(db, cfg, { username: REVIEWER_USER, password: REVIEWER_PASS }), 'updated');
      const row = db.prepare('SELECT role, password_hash FROM users WHERE username = ?').get(REVIEWER_USER) as { role: string; password_hash: string };
      assert.equal(row.role, 'reviewer');
      assert.equal(await verifyPassword(REVIEWER_PASS, row.password_hash), true);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('database readiness: unmigrated DB cannot authenticate users (fails cleanly instead of silently succeeding)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-unmig-'));
  const dbPath = join(dir, 'unmigrated.db');
  const db = openDb(dbPath);
  const cfg = loadConfig({ FIELDFENCE_DB_PATH: dbPath, FIELDFENCE_ADMIN_PASSWORD: ADMIN_PASS, FIELDFENCE_BCRYPT_COST: '4' });
  try {
    await assert.rejects(() => ensureReviewer(db, cfg, { username: REVIEWER_USER, password: REVIEWER_PASS }));
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
