import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PolicyOverrides } from '@fieldfence/contract';
import { applyOverrides, fetchOverrides, ReviewSyncError } from '../src/policy';
import { loadConfig } from '../src/config';
import { draftPolicy } from '../src/init';
import { ctx, ep, json, startServer } from './helpers';
import { runExecution } from '../src/run';

const ov = (rules: PolicyOverrides['rules']): PolicyOverrides => ({ revision: 1, generated_at: new Date().toISOString(), decision_count: 1, rules });
const BASE = { 'student|/api/me': { allow: ['id', 'name'], deny: ['secret'] }, 'admin|/api/me': { allow: ['*'], deny: [] } };

test('applyOverrides: ALLOW adds to allow and leaves deny; BLOCK adds to deny and removes from allow; both are sorted and the input is not mutated', () => {
  const before = JSON.stringify(BASE);
  const r = applyOverrides(BASE, ov({ 'student|/api/me': { allow: ['grade_explanation'], deny: ['name'] } }));
  assert.deepEqual(r.policies['student|/api/me'], { allow: ['grade_explanation', 'id'], deny: ['name', 'secret'] });
  assert.equal(r.applied, 2); assert.equal(JSON.stringify(BASE), before, 'input policy untouched');
});

test('applyOverrides: a decision can never create a rule for an unconfigured key (no access is invented)', () => {
  const r = applyOverrides(BASE, ov({ 'intruder|/api/me': { allow: ['id'], deny: [] } }));
  assert.equal(r.policies['intruder|/api/me'], undefined);
  assert.deepEqual(r.unknownKeys, ['intruder|/api/me']); assert.equal(r.applied, 0);
});

test('applyOverrides: the newest decision wins within one call (ALLOW then BLOCK of the same field cannot leave it in both lists)', () => {
  const r = applyOverrides({ k: { allow: ['a'], deny: ['b'] } }, ov({ k: { allow: ['b'], deny: ['a'] } }));
  assert.deepEqual(r.policies.k, { allow: ['b'], deny: ['a'] });
});

test('loadConfig with overrides changes the policy fingerprint (the backend can see which policy a run used)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ffa-'));
  writeFileSync(join(dir, 'policy.json'), JSON.stringify({ rules: BASE }));
  const cfg = { target: { base_url: 'http://127.0.0.1:4100' }, identities: { student: { token_env: 'T_STUDENT' } }, policy_file: 'policy.json', endpoints: [{ id: 'a', identity: 'student', path: '/api/me' }] };
  writeFileSync(join(dir, 'c.json'), JSON.stringify(cfg));
  const plain = loadConfig(join(dir, 'c.json'));
  const withOv = loadConfig(join(dir, 'c.json'), { overrides: ov({ 'student|/api/me': { allow: [], deny: ['risk_flag'] } }) });
  assert.notEqual(plain.policyFingerprint, withOv.policyFingerprint);
  assert.notEqual(plain.configFingerprint, withOv.configFingerprint);
  assert.deepEqual(withOv.policies['student|/api/me']!.deny, ['risk_flag', 'secret']);
  assert.equal(withOv.overridesApplied, 1);
});

test('fetchOverrides: sends the agent bearer token, validates the schema, and FAILS CLOSED on 401/500/garbage/unreachable', async () => {
  const good = ov({ k: { allow: ['a'], deny: [] } });
  let mode = 'ok';
  const s = await startServer((req, res) => {
    if (mode === 'ok') json(res, 200, good);
    else if (mode === '500') json(res, 500, { error: 'x' });
    else if (mode === 'garbage') json(res, 200, { revision: 1, rules: { k: { allow: ['*'], deny: [] } } });
    else json(res, 401, {});
  });
  try {
    assert.deepEqual((await fetchOverrides(s.url, 'agent-token-BBBBBBBBBBBBBBBBBBBBBB', 2000)).rules, good.rules);
    assert.equal(s.requests[0]!.headers.authorization, 'Bearer agent-token-BBBBBBBBBBBBBBBBBBBBBB');
    for (const m of ['500', 'garbage', '401']) { mode = m; await assert.rejects(fetchOverrides(s.url, 'agent-token-BBBBBBBBBBBBBBBBBBBBBB', 2000), ReviewSyncError, m); }
  } finally { await s.close(); }
  await assert.rejects(fetchOverrides('http://127.0.0.1:1', 'agent-token-BBBBBBBBBBBBBBBBBBBBBB', 500), ReviewSyncError);
});

test('overrides schema refuses wildcards, so a review can never become allow-all', async () => {
  const s = await startServer((_q, res) => json(res, 200, ov({ k: { allow: ['*'], deny: [] } })));
  try { await assert.rejects(fetchOverrides(s.url, 'agent-token-BBBBBBBBBBBBBBBBBBBBBB', 2000), /malformed/); } finally { await s.close(); }
});

// ---- init ----------------------------------------------------------------------------------------------------------
const roles: Record<string, Record<string, unknown>> = {
  'Bearer student-token-AAAAAAAAAAAA': { id: 1, name: 'A', profile: { display_name: 'a' } },
  'Bearer faculty-token-AAAAAAAAAAAA': { id: 1, name: 'A', profile: { display_name: 'a' }, risk_flag: 'x' },
  'Bearer admin-token-AAAAAAAAAAAAAA': { id: 1, name: 'A', profile: { display_name: 'a' }, risk_flag: 'x', admin_notes: 'n' },
};
const idents = (names: string[]) => names.map((n) => ({ name: n, tokenEnv: `T_${n.toUpperCase()}`, token: `${n}-token-${'A'.repeat(n === 'admin' ? 14 : 12)}` }));

test('init: common fields are allowed; partially-visible fields are NOT allowed (they surface as drift for review); missing ones are denied', async () => {
  const s = await startServer((req, res) => {
    const body = roles[String(req.headers.authorization)];
    if (!body) return json(res, 401, {});
    if (req.url === '/api/secret-area' && !String(req.headers.authorization).includes('admin')) return json(res, 403, { error: 'no' });
    json(res, 200, req.url === '/api/me' ? body : { items: [] });
  });
  try {
    const r = await draftPolicy({ baseUrl: s.url, identities: idents(['student', 'faculty', 'admin']), paths: ['/api/me', '/api/secret-area'], timeoutMs: 2000, maxBodyBytes: 4096, now: new Date('2026-01-01T00:00:00Z') });
    const rules = r.policy.rules;
    assert.deepEqual(rules['student|/api/me'], { allow: ['id', 'name', 'profile.display_name'], deny: ['admin_notes', 'risk_flag'] });
    assert.deepEqual(rules['faculty|/api/me'], { allow: ['id', 'name', 'profile.display_name'], deny: ['admin_notes'] }, 'risk_flag is faculty-visible but only partially: needs a human, not silently allowed');
    assert.deepEqual(rules['admin|/api/me']!.allow, ['id', 'name', 'profile.display_name']);
    assert.deepEqual(r.policy._draft.needs_review['faculty|/api/me'], ['risk_flag']);
    assert.deepEqual(r.policy._draft.needs_review['admin|/api/me'], ['admin_notes', 'risk_flag']);
    assert.equal(r.policy._draft.status, 'DRAFT - NOT REVIEWED');
    assert.ok(r.policy._draft.skipped.some((x) => x.path === '/api/secret-area' && /403/.test(x.reason)), 'a 403 is recorded as skipped, not drafted');
  } finally { await s.close(); }
});

test('init: a path only one role can read is drafted but WARNS loudly; unreadable everywhere is an error', async () => {
  const s = await startServer((req, res) => (String(req.headers.authorization).includes('student') ? json(res, 200, { id: 1, x: 2 }) : json(res, 403, {})));
  try {
    const r = await draftPolicy({ baseUrl: s.url, identities: idents(['student', 'faculty']), paths: ['/api/p'], timeoutMs: 2000, maxBodyBytes: 4096 });
    assert.ok(r.warnings.some((w) => /only one role could read it/.test(w)));
    assert.deepEqual(r.policy.rules['student|/api/p']!.allow, ['id', 'x']);
    await assert.rejects(draftPolicy({ baseUrl: s.url, identities: idents(['faculty']), paths: ['/api/p'], timeoutMs: 2000, maxBodyBytes: 4096 }), /nothing to draft/);
  } finally { await s.close(); }
});

test('init: the drafted config is a valid agent config and contains no token values', async () => {
  const s = await startServer((_q, res) => json(res, 200, { id: 1 }));
  try {
    const r = await draftPolicy({ baseUrl: s.url, identities: idents(['student', 'faculty']), paths: ['/api/a', '/api/b'], timeoutMs: 2000, maxBodyBytes: 4096 });
    const { validateConfigObject } = await import('../src/config.js');
    validateConfigObject(r.config);
    const text = JSON.stringify(r);
    assert.ok(!/token-A{6}/.test(text), 'tokens must never be written to the drafts');
    assert.ok(text.includes('T_STUDENT'), 'only the NAME of the env var is written');
  } finally { await s.close(); }
});

test('fetchOverrides: a non-200 answer is a failure EVEN IF its body looks like valid decisions, and redirects are never followed', async () => {
  const valid = JSON.stringify(ov({ 'a|/x': { allow: ['p'], deny: [] } }));
  for (const status of [500, 302, 403]) {
    const seen: RequestInit[] = [];
    const stub = (async (_u: unknown, init: RequestInit) => { seen.push(init); return new Response(valid, { status, headers: { 'content-type': 'application/json' } }); }) as unknown as typeof fetch;
    await assert.rejects(fetchOverrides('http://backend.invalid', 'agent-token-CCCCCCCCCCCCCCCCCCCCCC', 2000, stub), ReviewSyncError, 'status ' + status);
    assert.equal(seen[0]!.redirect, 'manual', 'the agent token must never be forwarded to a redirect target');
  }
  const ok = (async () => new Response(valid, { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  assert.deepEqual((await fetchOverrides('http://backend.invalid', 'agent-token-CCCCCCCCCCCCCCCCCCCCCC', 2000, ok)).rules, { 'a|/x': { allow: ['p'], deny: [] } });
});

test('init: a credential-looking field every role receives is drafted ALLOWED but FLAGGED; names never change the draft', async () => {
  const serve = (extra: Record<string, unknown>) => startServer((req, res) => {
    const base = roles[String(req.headers.authorization)];
    if (!base) return json(res, 401, {});
    json(res, 200, { id: 1, name: 'A', ...extra });
  });
  const run = async (extra: Record<string, unknown>) => { const s = await serve(extra); try { return await draftPolicy({ baseUrl: s.url, identities: idents(['student', 'faculty']), paths: ['/api/me'], timeoutMs: 2000, maxBodyBytes: 4096, now: new Date('2026-01-01T00:00:00Z') }); } finally { await s.close(); } };
  const withSecret = await run({ deluxeToken: 't', lastLoginIp: '1.2.3.4', zip: '560001' });
  const renamed = await run({ field_a: 't', field_b: '1.2.3.4', zip: '560001' });
  assert.deepEqual(withSecret.policy._draft.sensitive_allowed['student|/api/me'], [{ path: 'deluxeToken', word: 'token' }, { path: 'lastLoginIp', word: 'ip' }], 'zip is not flagged');
  assert.deepEqual(renamed.policy._draft.sensitive_allowed, {}, 'harmless names are not flagged');
  // The flag is a warning only: the same shape with innocent names yields the same number of allowed fields and no denies.
  assert.equal(withSecret.policy.rules['student|/api/me']!.allow.length, renamed.policy.rules['student|/api/me']!.allow.length);
  assert.deepEqual(withSecret.policy.rules['student|/api/me']!.deny, []);
  assert.ok(withSecret.warnings.some((w) => /credential- or identifier-looking/.test(w) && /changed nothing/.test(w)));
});

test('run results carry policy_key ONLY for a custom key (default identity|path stays off the wire)', async () => {
  const s = await startServer((_q, res) => json(res, 200, { id: 1 }));
  try {
    const custom = await runExecution(ep({ policy_key: 'shared-policy' }), ctx(s.url, { policies: { 'shared-policy': { allow: ['id'], deny: [] } } }));
    assert.equal(custom.policy_key, 'shared-policy');
    const dflt = await runExecution(ep({ policy_key: undefined }), ctx(s.url, { policies: { 's101|/api/x': { allow: ['id'], deny: [] } } }));
    assert.equal('policy_key' in dflt, false);
    const none = await runExecution(ep({ policy_key: null }), ctx(s.url));
    assert.equal('policy_key' in none, false);
  } finally { await s.close(); }
});
