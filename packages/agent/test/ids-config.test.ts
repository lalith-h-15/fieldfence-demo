import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { executionId, executionKey, runId } from '../src/ids';
import { validateConfigObject, ConfigError } from '../src/config';

const base = () => ({
  target: { base_url: 'http://127.0.0.1:4100' },
  identities: { s101: { token_env: 'TARGET_TOKEN_S101' } },
  policy_file: 'policy.json',
  endpoints: [{ id: 'a', identity: 's101', path: '/api/students/101' }],
});
const bad = (mut: (c: any) => void, re: RegExp) => { const c: any = base(); mut(c); assert.throws(() => validateConfigObject(c), re); };

test('ids: same inputs => same ids; any input change => different ids', () => {
  const k = { endpoint_id: 'a', identity: 's101', path: '/p', policy_key: 'k' };
  assert.equal(executionKey(k), executionKey({ ...k }));
  assert.notEqual(executionKey(k), executionKey({ ...k, path: '/q' }));
  assert.notEqual(executionKey(k), executionKey({ ...k, identity: 'admin1' }));
  assert.equal(runId('cfg', 'L'), runId('cfg', 'L'));
  assert.notEqual(runId('cfg', 'L'), runId('cfg', 'M'));
  assert.notEqual(runId('cfg', 'L'), runId('cfg2', 'L'));
  const ek = executionKey(k);
  assert.equal(executionId('run_a', ek), executionId('run_a', ek));
  assert.notEqual(executionId('run_a', ek), executionId('run_b', ek), 'execution_id must depend on the run');
  assert.match(runId('c', 'l'), /^run_[0-9a-f]{16}$/);
  assert.match(executionId('r', ek), /^ex_[0-9a-f]{24}$/);
});

test('config: a valid config parses with safe defaults', () => {
  const c = validateConfigObject(base());
  assert.equal(c.target.timeout_ms, 5000);
  assert.equal(c.endpoints[0]!.expected_status, 200);
});

test('config: a literal token inside the file is rejected (strict schema)', () => {
  bad((c) => { c.identities.s101.token = 'supersecrettoken1234567890'; }, /./);
  bad((c) => { c.identities.s101 = { token_env: 'supersecret token' }; }, /./);
});

test('config: dangerous paths rejected (scheme-relative, absolute URL, backslash, no leading slash)', () => {
  for (const p of ['//evil.com/x', 'http://evil.com/x', '/a\\b', 'api/x']) bad((c) => { c.endpoints[0].path = p; }, /./);
});

test('config: target base_url must be an origin only', () => {
  bad((c) => { c.target.base_url = 'http://127.0.0.1:4100/prefix'; }, /./);
  bad((c) => { c.target.base_url = 'ftp://x'; }, /./);
});

test('config: bounds on timeout and body size', () => {
  bad((c) => { c.target.timeout_ms = 5; }, /./);
  bad((c) => { c.target.timeout_ms = 10_000_000; }, /./);
});

test('config: duplicate ids and undeclared identities rejected', () => {
  bad((c) => { c.endpoints.push({ id: 'a', identity: 's101', path: '/b' }); }, /dup|unique|twice/i);
  bad((c) => { c.endpoints[0].identity = 'ghost'; }, /identity/i);
});

test('config: backend on the SAME origin as the target is rejected (token-separation guard)', () => {
  bad((c) => { c.backend = { url: 'http://127.0.0.1:4100' }; }, /origin|differ|same/i);
});

test('config: agent token env may not reuse a target identity token env', () => {
  bad((c) => { c.backend = { url: 'http://127.0.0.1:4200', agent_token_env: 'TARGET_TOKEN_S101' }; }, /token|env/i);
});

test('config: unknown keys rejected (typos do not silently disable checks)', () => {
  bad((c) => { c.endpoints[0].polcy_key = null; }, /./);
  bad((c) => { c.extra = 1; }, /./);
});
test('ConfigError is exported for CLI exit-2 mapping', () => assert.ok(new ConfigError('x') instanceof Error));

test('GitHub Action default run-label complies with CLI validation regex', () => {
  const yml = readFileSync(resolve(__dirname, '../../../.github/actions/fieldfence/action.yml'), 'utf8');
  const m = /run-label:\s*\{[^}]*default:\s*'([^']+)'/.exec(yml);
  assert.ok(m, 'action.yml must declare a default run-label');
  const rendered = m[1]!
    .replaceAll('${{ github.run_number }}', '123456')
    .replaceAll('${{ github.run_attempt }}', '3');
  assert.doesNotMatch(rendered, /\$\{\{/, 'all GitHub expressions in default run-label should be known numeric fields');
  assert.match(rendered, /^[A-Za-z0-9_.:-]{1,80}$/, `invalid default run-label: ${rendered}`);
});
