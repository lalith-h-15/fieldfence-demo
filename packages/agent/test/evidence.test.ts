import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunSubmissionSchema, CONTRACT_VERSION, ENGINE_REVISION } from '@fieldfence/contract';
import type { RunSubmission } from '@fieldfence/contract';
import { ConfigError } from '../src/config';
import { fingerprint, resolveEvidenceKey } from '../src/evidence';
import { runExecution } from '../src/run';
import { AGENT_TOKEN, TARGET_TOKEN, ctx, ep, evKey, json, startServer } from './helpers';

const SENTINEL = 'SENTINEL-PII-9f3a77c1-do-not-leak';
const SECOND = 'ANOTHER-SECRET-VALUE-55aa';

const wrap = (results: RunSubmission['results']): RunSubmission => ({
  schema_version: CONTRACT_VERSION,
  run: { run_id: 'run_0123456789abcdef', run_label: 't', started_at: new Date().toISOString(), finished_at: new Date().toISOString(), config_fingerprint: 'a'.repeat(64), policy_fingerprint: 'b'.repeat(64), engine_revision: ENGINE_REVISION, engine_fingerprint: 'c'.repeat(64), evidence_key_id: '1a2b3c4d', mode: 'run' },
  results,
} as RunSubmission);

async function leakyRun(preview: boolean) {
  const s = await startServer((_q, res) => json(res, 200, { id: 1, name: 'Allowed Name', secret: SENTINEL, drifty: SECOND }));
  try { return await runExecution(ep(), ctx(s.url, { evidenceKey: evKey(preview) })); } finally { await s.close(); }
}

test('evidence: breach AND drift are detected from the live response', async () => {
  const r = await leakyRun(false);
  assert.deepEqual(r.bopla.breaches, ['secret']);
  assert.deepEqual(r.bopla.drift, ['drifty']);
  assert.equal(r.evidence.length, 2);
});

test('evidence: by default NO raw value, NO substring, NO preview anywhere in the serialized result', async () => {
  const r = await leakyRun(false);
  const wire = JSON.stringify(wrap([r]));
  for (const needle of [SENTINEL, SECOND, 'SENTINEL', 'PII', 'ANOTHER', 'Allowed Name', TARGET_TOKEN]) assert.ok(!wire.includes(needle), `leaked: ${needle}`);
  for (const e of r.evidence) assert.equal((e as any).preview ?? null, null);
});

test('evidence: allowed (non-finding) properties produce no evidence at all', async () => {
  const r = await leakyRun(false);
  assert.ok(r.evidence.every((e) => e.property_path !== 'name' && e.property_path !== 'id'));
});

test('evidence: fingerprints are keyed HMACs (not plain SHA-256) and differ per key', async () => {
  const k1 = evKey(); const k2 = { ...evKey(), key: new Uint8Array(32).fill(9), keyId: '5e6f7a8b' };
  const f1 = fingerprint(k1, SENTINEL); const f2 = fingerprint(k2, SENTINEL);
  const { createHash } = await import('node:crypto');
  assert.notEqual(f1.digest, createHash('sha256').update(SENTINEL).digest('hex'), 'must not be a bare, dictionary-attackable hash');
  assert.notEqual(f1.digest, f2.digest);
  assert.equal(f1.digest, fingerprint(k1, SENTINEL).digest, 'deterministic under one key');
  assert.match(f1.digest, /^[0-9a-f]{64}$/);
  assert.equal(f1.key_id, '1a2b3c4d');
});

test('evidence: opt-in preview is masked (never the whole value)', async () => {
  const r = await leakyRun(true);
  const wire = JSON.stringify(wrap([r]));
  assert.ok(!wire.includes(SENTINEL));
  const e = r.evidence.find((x) => x.property_path === 'secret')!;
  const pv = JSON.stringify(e);
  assert.ok(pv.includes('SE'), 'preview shows at most the first 2 chars');
  assert.ok(!pv.includes('SENT'), 'but never 3+ chars');
});

test('evidence: the strict wire schema REJECTS a smuggled body / raw value field', async () => {
  const r = await leakyRun(false);
  assert.ok(RunSubmissionSchema.safeParse(wrap([r])).success, 'baseline is valid');
  assert.ok(!RunSubmissionSchema.safeParse(wrap([{ ...r, body: { secret: SENTINEL } } as any])).success);
  assert.ok(!RunSubmissionSchema.safeParse(wrap([{ ...r, evidence: [{ ...r.evidence[0], value: SENTINEL } as any] }])).success);
  assert.ok(!RunSubmissionSchema.safeParse({ ...wrap([r]), response_body: '{}' } as any).success);
});

test('evidence: a second distinct value yields a different fingerprint (so changes are visible without values)', async () => {
  const s1 = await startServer((_q, res) => json(res, 200, { id: 1, secret: 'value-one-xxxxxxxx' }));
  const s2 = await startServer((_q, res) => json(res, 200, { id: 1, secret: 'value-two-xxxxxxxx' }));
  try {
    const a = await runExecution(ep(), ctx(s1.url)); const b = await runExecution(ep(), ctx(s2.url));
    assert.notDeepEqual(a.evidence[0], b.evidence[0]);
  } finally { await s1.close(); await s2.close(); }
});

test('evidence key: too-short key is a hard ConfigError; absent key => ephemeral; valid key honoured and not embedded in key_id', () => {
  assert.throws(() => resolveEvidenceKey({ K: 'short' }, 'K', false), (e: Error) => e.name === 'Error' && e instanceof ConfigError);
  const eph = resolveEvidenceKey({}, 'K', false);
  assert.equal(eph.ephemeral, true); assert.match(eph.keyId, /^ephemeral-[0-9a-f]{8}$/);
  const good = resolveEvidenceKey({ K: 'x'.repeat(40) }, 'K', false);
  assert.equal(good.ephemeral, false); assert.match(good.keyId, /^[0-9a-f]{8}$/);
});

test('deep scan: neither token ever appears in a full serialized run', async () => {
  const r = await leakyRun(true);
  const wire = JSON.stringify(wrap([r]));
  assert.ok(!wire.includes(TARGET_TOKEN)); assert.ok(!wire.includes(AGENT_TOKEN));
});
