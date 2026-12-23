import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONTRACT_VERSION, ENGINE_REVISION, SUBMIT_PATH } from '@fieldfence/contract';
import type { RunSubmission } from '@fieldfence/contract';
import { SubmitError, submitRun } from '../src/submit';
import { runExecution } from '../src/run';
import { AGENT_TOKEN, TARGET_TOKEN, ctx, ep, json, startServer } from './helpers';

async function sampleRun(): Promise<RunSubmission> {
  const t = await startServer((_q, res) => json(res, 200, { id: 1, secret: 'zzzzzzzz' }));
  try {
    const r = await runExecution(ep(), ctx(t.url));
    return { schema_version: CONTRACT_VERSION, run: { run_id: 'run_abcdef0123456789', run_label: 'x', started_at: new Date().toISOString(), finished_at: new Date().toISOString(), config_fingerprint: 'a'.repeat(64), policy_fingerprint: 'b'.repeat(64), engine_revision: ENGINE_REVISION, engine_fingerprint: 'c'.repeat(64), evidence_key_id: '1a2b3c4d', mode: 'run' }, results: [r] } as RunSubmission;
  } finally { await t.close(); }
}
const opts = (url: string, extra = {}) => ({ backendUrl: url, agentToken: AGENT_TOKEN, timeoutMs: 1000, baseDelayMs: 1, sleep: async () => {}, ...extra });

test('submit: POSTs to the contract path with Bearer agent token and Idempotency-Key = run_id', async () => {
  const b = await startServer((_q, res) => json(res, 201, { ok: true }));
  try {
    const rc = await submitRun(await sampleRun(), opts(b.url));
    assert.equal(rc.attempts, 1);
    assert.equal(b.requests[0]!.url, SUBMIT_PATH);
    assert.equal(b.requests[0]!.headers.authorization, `Bearer ${AGENT_TOKEN}`);
    assert.equal(b.requests[0]!.headers['idempotency-key'], 'run_abcdef0123456789');
  } finally { await b.close(); }
});

test('submit: the TARGET token never reaches the backend', async () => {
  const seen: string[] = [];
  const b = await startServer((req, res) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => { seen.push(d, JSON.stringify(req.headers)); json(res, 201, {}); }); });
  try {
    await submitRun(await sampleRun(), opts(b.url));
    assert.ok(seen.every((x) => !x.includes(TARGET_TOKEN)));
    assert.ok(seen.every((x) => !x.includes('zzzzzzzz')), 'raw leaked value must not be in the body either');
  } finally { await b.close(); }
});

test('submit: the AGENT token is never sent to the target (separate code path)', async () => {
  const t = await startServer((_q, res) => json(res, 200, { id: 1 }));
  try { await runExecution(ep(), ctx(t.url)); assert.ok(!JSON.stringify(t.requests).includes(AGENT_TOKEN)); } finally { await t.close(); }
});

test('submit: retries 503 with backoff then succeeds', async () => {
  let n = 0;
  const b = await startServer((_q, res) => (++n < 3 ? json(res, 503, {}) : json(res, 201, {})));
  try { const rc = await submitRun(await sampleRun(), opts(b.url)); assert.equal(rc.attempts, 3); assert.equal(n, 3); } finally { await b.close(); }
});

test('submit: gives up after the attempt budget => UNAVAILABLE', async () => {
  const b = await startServer((_q, res) => json(res, 503, {}));
  try {
    await assert.rejects(submitRun(await sampleRun(), opts(b.url, { attempts: 3 })), (e: any) => e instanceof SubmitError && e.kind === 'UNAVAILABLE' && e.attempts === 3);
    assert.equal(b.requests.length, 3);
  } finally { await b.close(); }
});

test('submit: 401 is NOT retried => AUTH_REJECTED', async () => {
  const b = await startServer((_q, res) => json(res, 401, {}));
  try {
    await assert.rejects(submitRun(await sampleRun(), opts(b.url)), (e: any) => e.kind === 'AUTH_REJECTED');
    assert.equal(b.requests.length, 1);
  } finally { await b.close(); }
});

test('submit: other 4xx is not retried => REJECTED', async () => {
  const b = await startServer((_q, res) => json(res, 422, {}));
  try { await assert.rejects(submitRun(await sampleRun(), opts(b.url)), (e: any) => e.kind === 'REJECTED'); assert.equal(b.requests.length, 1); } finally { await b.close(); }
});

test('submit: connection refused is retried then UNAVAILABLE', async () => {
  const b = await startServer(() => {}); const url = b.url; await b.close();
  await assert.rejects(submitRun(await sampleRun(), opts(url, { attempts: 2 })), (e: any) => e.kind === 'UNAVAILABLE' && e.attempts === 2);
});

test('submit: a payload that violates the contract is refused locally and never sent', async () => {
  const b = await startServer((_q, res) => json(res, 201, {}));
  try {
    const run = await sampleRun();
    await assert.rejects(submitRun({ ...run, results: [{ ...run.results[0], body: { x: 1 } } as any] }, opts(b.url)), (e: any) => e.kind === 'INVALID_PAYLOAD');
    assert.equal(b.requests.length, 0);
  } finally { await b.close(); }
});
