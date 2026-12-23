// Regression tests for the findings fixed in the independent audit (see AUDIT_CHANGES.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { checkResult } from '../src/consistency';
import { ADMIN_PASS, ADMIN_USER, post, startBackend } from './fixtures';

test('SEC-02: consistency check is not quadratic (20,000 observations must not block the event loop for seconds)', () => {
  const paths = Array.from({ length: 20000 }, (_, i) => `p${i}`);
  const r: any = {
    execution_id: 'ex', http: { status: 200 }, status_result: 'STATUS_MATCH', operational_error: null, evidence: [], verdict: 'PASS', exit_code: 0,
    bopla: { outcome: 'EVALUATED', breaches: paths, drift: [], drift_state: 'NO_DRIFT', containers: [],
      observations: paths.map((p) => ({ property_path: p, policy_state: 'EXPLICITLY_DENIED', presence: 'PRESENT', decision: 'ALERT_BREACH' })) },
  };
  const t = Date.now(); const problems = checkResult(r); const ms = Date.now() - t;
  assert.ok(ms < 2000, `checkResult took ${ms} ms (was ~14,600 ms before the fix)`);
  assert.ok(problems.length > 0, 'the inconsistent claim must still be rejected (evidence missing, verdict PASS with breaches)');
});

test('SEC-02b: list comparison is still a multiset comparison (order-insensitive, duplicates and missing entries detected)', () => {
  const mk = (breaches: string[]): any => ({
    execution_id: 'ex', http: { status: 200 }, status_result: 'STATUS_MATCH', operational_error: null, evidence: [], verdict: 'PASS', exit_code: 0,
    bopla: { outcome: 'EVALUATED', breaches, drift: [], drift_state: 'NO_DRIFT', containers: [],
      observations: ['a', 'b'].map((p) => ({ property_path: p, policy_state: 'EXPLICITLY_DENIED', presence: 'PRESENT', decision: 'ALERT_BREACH' })) },
  });
  const listProblem = (r: any) => checkResult(r).some((x) => /breaches list does not match/.test(x));
  assert.equal(listProblem(mk(['b', 'a'])), false, 'order must not matter');
  assert.equal(listProblem(mk(['a', 'a'])), true, 'duplicate in place of b');
  assert.equal(listProblem(mk(['a'])), true, 'missing entry');
  assert.equal(listProblem(mk(['a', 'b', 'c'])), true, 'extra entry');
});

test('SEC-03: a third party failing logins for "admin" from another address cannot lock the real admin out', async () => {
  const b = await startBackend({ env: { FIELDFENCE_TRUST_PROXY: 'true' } });
  try {
    const attempt = (ip: string, pw: string) => post(b.url, '/api/v1/auth/login', { username: ADMIN_USER, password: pw }, { 'x-fieldfence-csrf': '1', 'x-forwarded-for': ip });
    for (let i = 0; i < 6; i++) await attempt('203.0.113.9', 'wrong-password-' + i);
    assert.equal((await attempt('203.0.113.9', 'wrong-again')).status, 429, 'the attacker address itself is throttled');
    assert.equal((await attempt('203.0.113.9', ADMIN_PASS)).status, 429, 'and stays throttled even with the right password');
    assert.equal((await attempt('198.51.100.7', ADMIN_PASS)).status, 200, 'the legitimate admin on another address still gets in');
  } finally { await b.stop(); }
});

test('SEC-04: the SQLite database file is owner-only (mode 600)', { skip: process.platform === 'win32' }, async () => {
  const b = await startBackend();
  try { assert.equal(statSync(b.dbPath).mode & 0o077, 0, 'group/other permission bits must be clear'); } finally { await b.stop(); }
});
