import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { EvidenceKey } from '@fieldfence/agent';
import { count, get, post, startBackend } from './fixtures';
import type { TestBackend } from './fixtures';
import { DemoManager } from '../src/demo/engine';

const H = { 'x-fieldfence-csrf': '1' };
const P = '/api/public/v1';
const withBackend = async (fn: (b: TestBackend) => Promise<void>, opts: Parameters<typeof startBackend>[0] = {}) => { const b = await startBackend(opts); try { await fn(b); } finally { await b.stop(); } };

async function playAll(b: TestBackend): Promise<{ id: string; stages: any[] }> {
  const c = await post(b.url, `${P}/demo/runs`, {}, H); assert.equal(c.status, 201);
  const id = c.body.run.id as string; const stages: any[] = [];
  for (let i = 0; i < 7; i++) { const r = await post(b.url, `${P}/demo/runs/${id}/advance`, {}, H); assert.equal(r.status, 200, JSON.stringify(r.body)); stages.push(r.body.stage); }
  return { id, stages };
}

test('public read-only access works with NO login, cookie or token', async () => {
  await withBackend(async (b) => {
    const s = await get(b.url, `${P}/status`); assert.equal(s.status, 200); assert.equal(s.body.demo_enabled, true);
    const d = await get(b.url, `${P}/demo`); assert.equal(d.status, 200); assert.equal(d.body.stages.length, 7);
    assert.ok(d.body.disclosure.simulated.length >= 2, 'simulated parts are disclosed');
    assert.equal(s.headers.get('cache-control'), 'no-store');
  });
});

test('protected administrative endpoints REMAIN protected (no session => 401)', async () => {
  await withBackend(async (b) => {
    for (const p of ['/overview', '/findings', '/findings/1', '/executions', '/runs', '/targets', '/agents', '/reviews', '/reviews/export', '/reviews/history', '/system', '/events']) {
      assert.equal((await get(b.url, `/api/v1${p}`)).status, 401, `GET /api/v1${p}`);
    }
    for (const [p, body] of [['/agents', { name: 'intruder-agent' }], ['/reviews', { decision: 'ALLOW' }], ['/agents/ag_000000000000/revoke', {}]] as const) {
      assert.equal((await post(b.url, `/api/v1${p}`, body, H)).status, 401, `POST /api/v1${p}`);
    }
    assert.equal((await post(b.url, '/api/agent/v1/runs', {}, {})).status, 401, 'agent ingest still needs a token');
    assert.equal((await get(b.url, '/api/agent/v1/ping')).status, 401);
    // the public router exposes nothing administrative
    for (const p of ['/agents', '/findings', '/reviews', '/system', '/overview', '/auth/me']) assert.equal((await get(b.url, P + p)).status, 404, P + p);
  });
});

test('a dashboard session is neither needed nor honoured by the public API (no cookies set)', async () => {
  await withBackend(async (b) => {
    const r = await post(b.url, `${P}/demo/runs`, {}, H);
    assert.equal(r.headers.get('set-cookie'), null);
    await post(b.url, `${P}/demo/runs/${r.body.run.id}/reset`, {}, H);
  });
});

test('full demo lifecycle runs the REAL agent and reports real verdicts; reset and replay work', async () => {
  await withBackend(async (b) => {
    const first = await playAll(b);
    const [baseline, change, evaluate, finding, gate, fix, recheck] = first.stages;
    assert.deepEqual(first.stages.map((s) => s.id), ['baseline', 'change', 'evaluate', 'finding', 'gate_fail', 'fix', 'recheck']);
    assert.equal(baseline.exit_code, 0); assert.equal(baseline.counts.PASS, 13); assert.equal(baseline.counts.CONFIRMED_BOPLA, 0);
    assert.ok(!baseline.results.some((r: any) => 'risk_flag' in (r.body ?? {})), 'clean baseline has no risk_flag');

    assert.deepEqual(change.added, ['risk_flag']); assert.equal(change.http_status, 200); assert.equal(change.after.risk_flag, 'HIGH_ATTRITION_RISK');
    assert.ok(change.json_diff.some((l: any) => l.kind === 'added' && l.text.includes('"risk_flag"')));

    assert.equal(evaluate.exit_code, 1); assert.equal(evaluate.counts.CONFIRMED_BOPLA, 1);
    const bad = evaluate.results.filter((r: any) => r.verdict === 'CONFIRMED_BOPLA');
    assert.equal(bad.length, 1); assert.equal(bad[0].identity, 's101'); assert.equal(bad[0].path, '/api/students/101'); assert.deepEqual(bad[0].breaches, ['risk_flag']);
    assert.ok('risk_flag' in bad[0].body, 'the displayed body is the one the agent received');

    assert.equal(finding.findings.length, 1); assert.equal(finding.findings[0].class, 'CONFIRMED_BOPLA'); assert.equal(finding.findings[0].property_path, 'risk_flag'); assert.equal(finding.findings[0].active, true);
    assert.equal(gate.status, 'failed'); assert.equal(gate.exit_code, 1); assert.equal(gate.simulated, true);
    assert.match(gate.disclosure, /Simulated/); assert.doesNotMatch(JSON.stringify(gate), /github\.com/i);
    assert.deepEqual(fix.removed, ['risk_flag']); assert.ok(!('risk_flag' in fix.after));
    assert.equal(recheck.exit_code, 0); assert.equal(recheck.counts.PASS, 13); assert.equal(recheck.gate.status, 'passed');
    assert.equal(recheck.backend.findings_active, 0); assert.equal(recheck.backend.findings_resolved, 1);

    // finished runs refuse more work; the snapshot is retrievable; reset removes everything
    const extra = await post(b.url, `${P}/demo/runs/${first.id}/advance`, {}, H); assert.equal(extra.status, 409); assert.equal(extra.body.error.code, 'DEMO_COMPLETE');
    const snap = await get(b.url, `${P}/demo/runs/${first.id}`); assert.equal(snap.status, 200); assert.equal(snap.body.run.stages.length, 7); assert.equal(snap.body.run.complete, true);
    assert.deepEqual(snap.body.run.events.map((e: any) => e.seq), snap.body.run.events.map((_: unknown, i: number) => i + 1));
    assert.equal((await post(b.url, `${P}/demo/runs/${first.id}/reset`, {}, H)).body.existed, true);
    assert.equal((await get(b.url, `${P}/demo/runs/${first.id}`)).status, 404);
    assert.equal(b.demo.active, 0);

    // replay: a brand-new isolated run reaches the same verdicts
    const again = await playAll(b);
    assert.notEqual(again.id, first.id);
    assert.deepEqual(again.stages.map((s) => s.exit_code ?? s.status ?? s.findings?.length), first.stages.map((s) => s.exit_code ?? s.status ?? s.findings?.length));
    assert.equal(again.stages[2].counts.CONFIRMED_BOPLA, 1);
    assert.notEqual(again.stages[0].run_id, first.stages[0].run_id, 'each replay is a new real run against its own server');
    await post(b.url, `${P}/demo/runs/${again.id}/reset`, {}, H);
  });
});

test('results are computed, not hardcoded: a different developer change gives different findings; no change gives none', async () => {
  const none = new DemoManager({ regress: (c) => c });
  const leak = new DemoManager({ regress: (c) => ({ ...c, serializeStudent: (s, v, o) => ({ ...c.serializeStudent(s, v, o), admin_notes: s.admin_notes }) }) });
  try {
    const run = async (m: DemoManager) => { const r = await m.create(); const out: any[] = []; for (let i = 0; i < 7; i++) out.push((await r.advance() as any).stage); return out; };
    const a = await run(none);
    assert.equal(a[2].exit_code, 0); assert.equal(a[2].counts.CONFIRMED_BOPLA, 0); assert.equal(a[3].findings.length, 0); assert.equal(a[4].status, 'passed');
    const c = await run(leak);
    assert.equal(c[2].exit_code, 1); assert.deepEqual(c[2].results.find((r: any) => r.verdict === 'CONFIRMED_BOPLA').breaches, ['admin_notes']);
    assert.equal(c[3].findings[0].property_path, 'admin_notes'); assert.equal(c[4].status, 'failed');
  } finally { none.closeAll(); leak.closeAll(); }
});

test('demo state never touches the production database', async () => {
  await withBackend(async (b) => {
    const tables = ['runs', 'executions', 'findings', 'evidence', 'agents', 'events', 'review_decisions', 'sessions', 'users'];
    const snap = () => JSON.stringify(tables.map((t) => count(b.db, t)));
    const before = snap();
    const { id } = await playAll(b);
    assert.equal(snap(), before);
    await post(b.url, `${P}/demo/runs/${id}/reset`, {}, H);
  });
});

test('no secrets leak: no target tokens, agent tokens, password hashes or config in any public response', async () => {
  await withBackend(async (b) => {
    const seen: string[] = [JSON.stringify((await get(b.url, `${P}/demo`)).body), JSON.stringify((await get(b.url, `${P}/status`)).body)];
    const c = await post(b.url, `${P}/demo/runs`, {}, H); seen.push(JSON.stringify(c.body)); const id = c.body.run.id;
    for (let i = 0; i < 7; i++) seen.push(JSON.stringify((await post(b.url, `${P}/demo/runs/${id}/advance`, {}, H)).body));
    seen.push(JSON.stringify((await get(b.url, `${P}/demo/runs/${id}`)).body));
    const all = seen.join('\n');
    const tokens = Object.values((b.demo.get(id) as unknown as { tokens: Record<string, string> }).tokens);
    assert.equal(tokens.length, 4); for (const t of tokens) assert.ok(!all.includes(t), 'a per-run target token appears in a public response');
    assert.doesNotMatch(all, /(?<![0-9a-f])[0-9a-f]{48}(?![0-9a-f])/i, 'a 24-byte hex token-shaped string appears');
    assert.doesNotMatch(all, /ffa\.ag_/); assert.doesNotMatch(all, /\$2[aby]\$/); assert.doesNotMatch(all, /FIELDFENCE_[A-Z]|ADMIN_PASSWORD|Bearer |ff_session/);
    assert.ok(!all.includes(b.agent.token));
    await post(b.url, `${P}/demo/runs/${id}/reset`, {}, H);
  });
});

test('input validation: CSRF header, bad ids, bad JSON and oversized bodies are refused', async () => {
  await withBackend(async (b) => {
    assert.equal((await post(b.url, `${P}/demo/runs`, {}, {})).status, 403);
    assert.equal((await post(b.url, `${P}/demo/runs`, {}, { ...H, origin: 'https://evil.example' })).status, 403);
    for (const id of ['nope', 'dm_', 'dm_ZZZZZZZZZZZZZZZZ', 'dm_0123456789abcdef', '../../etc/passwd', 'dm_0123456789abcdef0']) {
      assert.equal((await get(b.url, `${P}/demo/runs/${encodeURIComponent(id)}`)).status, 404, id);
      assert.equal((await post(b.url, `${P}/demo/runs/${encodeURIComponent(id)}/advance`, {}, H)).status, 404, id);
    }
    assert.equal((await post(b.url, `${P}/demo/runs`, '{bad json', H)).status, 400);
    assert.equal((await post(b.url, `${P}/demo/runs`, { pad: 'x'.repeat(5000) }, H)).status, 413);
    assert.equal(b.demo.active, 0, 'refused requests create nothing');
  });
});

test('limits: concurrent-run cap, start rate limit, and one stage at a time per run', async () => {
  await withBackend(async (b) => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await post(b.url, `${P}/demo/runs`, {}, H)).body.run.id);
    const busy = await post(b.url, `${P}/demo/runs`, {}, H); assert.equal(busy.status, 503); assert.equal(busy.body.error.code, 'DEMO_BUSY');
    // two simultaneous advances on one run: exactly one executes, the other is refused (no corrupted state)
    const [x, y] = await Promise.all([post(b.url, `${P}/demo/runs/${ids[0]}/advance`, {}, H), post(b.url, `${P}/demo/runs/${ids[0]}/advance`, {}, H)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    const snap = await get(b.url, `${P}/demo/runs/${ids[0]}`); assert.equal(snap.body.run.stages.length, 1);
    for (const id of ids) await post(b.url, `${P}/demo/runs/${id}/reset`, {}, H);
    // rate limit: 8 starts per minute per IP (4 already used above, plus the refused 5th also counted)
    let limited = 0;
    for (let i = 0; i < 6; i++) { const r = await post(b.url, `${P}/demo/runs`, {}, H); if (r.status === 429) limited++; else await post(b.url, `${P}/demo/runs/${r.body.run.id}/reset`, {}, H); }
    assert.ok(limited >= 1, 'start rate limit engaged');
  });
});

test('runs expire when idle and are cleaned up; concurrent runs do not share state', async () => {
  const m = new DemoManager({ idleMs: 50 });
  try {
    const a = await m.create(); const c = await m.create();
    await a.advance(); await a.advance();                                   // a is now in the "changed" state
    const ca = (await c.advance() as any).stage;                            // c is independent: still clean
    assert.equal(ca.exit_code, 0); assert.equal(ca.counts.PASS, 13);
    const cc = (await c.advance() as any).stage;                            // c's own change step shows its own diff
    assert.deepEqual(cc.added, ['risk_flag']);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(m.sweep(), 2); assert.equal(m.active, 0);
    assert.throws(() => m.get(a.id), /No such demo run/);
  } finally { m.closeAll(); }
});

test('FIELDFENCE_PUBLIC_DEMO=false turns the public demo off', async () => {
  await withBackend(async (b) => {
    assert.equal((await get(b.url, `${P}/demo`)).body.error.code, 'DEMO_DISABLED');
    assert.equal((await post(b.url, `${P}/demo/runs`, {}, H)).status, 404);
    assert.equal((await get(b.url, `${P}/status`)).body.demo_enabled, false);
  }, { env: { FIELDFENCE_PUBLIC_DEMO: 'false' } });
});

test('every event names the real component that performed it (event → node mapping), with valid topology ids', async () => {
  await withBackend(async (b) => {
    const { id } = await playAll(b);
    const snap = (await get(b.url, `${P}/demo/runs/${id}`)).body.run; const ev = snap.events as any[];
    const NODES = new Set(['identity', 'api', 'agent', 'policy', 'backend', 'ci']); const EDGES = new Set(['creds', 'req', 'res', 'eval', 'verdict', 'submit', 'gate']);
    for (const e of ev) { assert.ok(NODES.has(e.actor), `actor ${e.actor}`); if (e.edge) assert.ok(EDGES.has(e.edge), `edge ${e.edge}`); }
    const by = (stage: string, level?: string) => ev.filter((e) => e.stage === stage && (!level || e.level === level));
    assert.ok(by('baseline').some((e) => e.actor === 'agent' && e.edge === 'req'), 'agent sends requests');
    assert.ok(by('change').some((e) => e.actor === 'api' && e.level === 'sim'), 'the simulated code change is attributed to the API component');
    assert.ok(by('evaluate', 'fail').every((e) => e.actor === 'policy' && e.edge === 'verdict'), 'forbidden-field events come from the policy engine');
    assert.ok(by('finding', 'fail').every((e) => e.actor === 'backend'), 'findings are recorded by the backend');
    assert.ok(by('gate_fail').every((e) => e.actor === 'ci' && e.edge === 'gate'), 'gate events belong to the CI gate');
    assert.ok(by('recheck').some((e) => e.actor === 'backend' && e.level === 'ok'));
    assert.ok(!JSON.stringify(ev).includes('Bearer'), 'events carry no credentials');
  });
});

test('ephemeral evidence keys: unique per run, reused across scans, verifiable, cleared on destroy, never leaked', async () => {
  await withBackend(async (b) => {
    const keyOf = (id: string) => (b.demo.get(id) as unknown as { evidenceKey: EvidenceKey | null }).evidenceKey;
    const seen: string[] = [];

    // Run 1: check key properties and capture all public responses & activity logs
    const c1 = await post(b.url, `${P}/demo/runs`, {}, H); assert.equal(c1.status, 201);
    const id1 = c1.body.run.id as string; seen.push(JSON.stringify(c1.body));
    const k1 = keyOf(id1); assert.ok(k1, 'key exists while run is active');
    assert.equal(k1.key.length, 32, '32 random bytes');
    assert.equal(k1.ephemeral, true);
    assert.equal(k1.preview, false);
    assert.match(k1.keyId, /^ephemeral-[0-9a-f]{8}$/);
    const k1Bytes = Buffer.from(k1.key);
    const k1Encodings = [k1Bytes.toString('hex'), k1Bytes.toString('base64'), k1Bytes.toString('base64url')];

    // Advance run 1 through all 7 stages (baseline, change, evaluate, finding, gate_fail, fix, recheck)
    const stages1: any[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await post(b.url, `${P}/demo/runs/${id1}/advance`, {}, H);
      assert.equal(r.status, 200); seen.push(JSON.stringify(r.body)); stages1.push(r.body.stage);
    }
    const snap1 = await get(b.url, `${P}/demo/runs/${id1}`); assert.equal(snap1.status, 200);
    seen.push(JSON.stringify(snap1.body));

    // Same key reused for all scans (baseline=0, evaluate=2, recheck=6)
    const keyAfter = keyOf(id1);
    assert.ok(keyAfter);
    assert.equal(keyAfter.keyId, k1.keyId);
    assert.ok(Buffer.from(keyAfter.key).equals(k1Bytes));
    assert.equal(stages1[0].backend.verified, true);
    assert.equal(stages1[2].backend.verified, true);
    assert.equal(stages1[6].backend.verified, true);

    // Finding evidence fingerprint is verifiable with run 1's key and matches expected HMAC-SHA256
    const f1 = stages1[3].findings[0];
    assert.ok(f1?.evidence?.fingerprint, 'finding carries fingerprint evidence');
    assert.equal(f1.evidence.fingerprint.key_id, k1.keyId);
    assert.equal(f1.evidence.fingerprint.algorithm, 'HMAC-SHA256');
    const expectedDigest = createHmac('sha256', k1Bytes).update(JSON.stringify(['HIGH_ATTRITION_RISK'])).digest('hex');
    assert.equal(f1.evidence.fingerprint.digest, expectedDigest);

    // Resolved finding in recheck uses the same key_id and digest
    const res1 = stages1[6].resolved[0];
    assert.equal(res1.evidence.fingerprint.key_id, k1.keyId);
    assert.equal(res1.evidence.fingerprint.digest, expectedDigest);

    // Raw key never appears in any public API response or activity log
    const allPublic = seen.join('\n');
    const allEvents = JSON.stringify(snap1.body.run.events);
    for (const enc of k1Encodings) {
      assert.ok(!allPublic.includes(enc), 'raw evidence key must never appear in public API responses');
      assert.ok(!allEvents.includes(enc), 'raw evidence key must never appear in activity logs');
    }

    // Run 2: independent run gets a different key and different keyId
    const c2 = await post(b.url, `${P}/demo/runs`, {}, H); assert.equal(c2.status, 201);
    const id2 = c2.body.run.id as string;
    const k2 = keyOf(id2); assert.ok(k2);
    assert.equal(k2.key.length, 32); assert.equal(k2.ephemeral, true); assert.equal(k2.preview, false);
    assert.notEqual(k2.keyId, k1.keyId, 'independent runs must have distinct keyIds');
    assert.ok(!Buffer.from(k2.key).equals(k1Bytes), 'independent runs must have distinct raw keys');

    // Run 1 destroyed via reset: key is zeroed and unreachable
    const run1Ref = b.demo.get(id1) as unknown as { evidenceKey: EvidenceKey | null };
    assert.equal((await post(b.url, `${P}/demo/runs/${id1}/reset`, {}, H)).body.existed, true);
    assert.equal(run1Ref.evidenceKey, null, 'evidence key reference is cleared on destroy');
    assert.ok(k1.key.every((byte) => byte === 0), 'raw key bytes are zeroed on destroy');
    assert.equal((await post(b.url, `${P}/demo/runs/${id1}/advance`, {}, H)).status, 404);

    // Clean up run 2
    await post(b.url, `${P}/demo/runs/${id2}/reset`, {}, H);
  });
});

test('failed demo run does not affect concurrent runs and does not leak internal error details', async () => {
  const m = new DemoManager({
    regress: (clean) => ({
      ...clean,
      serializeStudent: () => { throw new Error('internal secret C:\\private\\path\\key.pem token=secret123'); },
    }),
  });
  const healthy = new DemoManager();
  try {
    const failing = await m.create();
    const ok = await healthy.create();
    await failing.advance(); // baseline passes
    await failing.advance(); // change probes API (HTTP 500 from target-api)
    const snapBefore = failing.snapshot() as { stages: any[] };
    assert.equal(snapBefore.stages.length, 2);
    // Simulate a direct failure in advance() via a broken db handle (internal error path)
    (failing as unknown as { db: { prepare: () => never } }).db = { prepare: () => { throw new Error('internal secret C:\\private\\path\\key.pem token=secret123'); } };
    await assert.rejects(
      () => failing.advance(),
      (e: any) => {
        assert.equal(e.status, 500);
        assert.equal(e.code, 'DEMO_STAGE_FAILED');
        assert.doesNotMatch(e.message, /private|key\.pem|secret123|stack/i);
        return true;
      },
    );
    const snap = failing.snapshot() as { failed: boolean; events: { msg: string }[] };
    assert.equal(snap.failed, true);
    assert.doesNotMatch(JSON.stringify(snap.events), /C:\\\\private|key\.pem|secret123/i);
    // Concurrent healthy run is completely unaffected
    const okStage = (await ok.advance() as any).stage;
    assert.equal(okStage.exit_code, 0);
    assert.equal(okStage.counts.PASS, 13);
  } finally { m.closeAll(); healthy.closeAll(); }
});

test('reset during active stage returns 409 DEMO_BUSY; idle reset cleans up and concurrent runs stay unaffected', async () => {
  await withBackend(async (b) => {
    const c1 = await post(b.url, `${P}/demo/runs`, {}, H); assert.equal(c1.status, 201);
    const id1 = c1.body.run.id as string;
    const c2 = await post(b.url, `${P}/demo/runs`, {}, H); assert.equal(c2.status, 201);
    const id2 = c2.body.run.id as string;

    const run1 = b.demo.get(id1) as unknown as { busy: boolean; evidenceKey: EvidenceKey | null; stages: unknown[]; next: number; destroyed: boolean; destroy: () => void };
    const k1 = run1.evidenceKey; assert.ok(k1);

    // Start advancing run 1 and concurrently attempt reset while stage is running
    const advPromise = post(b.url, `${P}/demo/runs/${id1}/advance`, {}, H);
    while (!run1.busy) await new Promise((r) => setImmediate(r));
    const resetBusy = await post(b.url, `${P}/demo/runs/${id1}/reset`, {}, H);
    assert.equal(resetBusy.status, 409, 'reset must be rejected with 409 while stage is busy');
    assert.equal(resetBusy.body.error.code, 'DEMO_BUSY');
    assert.equal(run1.destroyed, false, 'busy run must not be destroyed by rejected reset');

    // Run 1 finishes its in-flight stage cleanly
    const advRes = await advPromise;
    assert.equal(advRes.status, 200);
    assert.equal(run1.stages.length, 1);
    assert.equal(run1.next, 1);

    // Concurrent healthy run 2 is completely unaffected
    const adv2 = await post(b.url, `${P}/demo/runs/${id2}/advance`, {}, H);
    assert.equal(adv2.status, 200);
    assert.equal(adv2.body.stage.exit_code, 0);

    // Normal reset of idle run 1 succeeds, zeroes evidence key, and is idempotent
    const resetOk = await post(b.url, `${P}/demo/runs/${id1}/reset`, {}, H);
    assert.equal(resetOk.status, 200);
    assert.equal(resetOk.body.ok, true);
    assert.equal(resetOk.body.existed, true);
    assert.equal(run1.destroyed, true);
    assert.equal(run1.evidenceKey, null);
    assert.ok(k1.key.every((byte) => byte === 0), 'evidence key bytes zeroed on reset');

    // Idempotent destroy and repeated reset
    run1.destroy();
    const resetAgain = await post(b.url, `${P}/demo/runs/${id1}/reset`, {}, H);
    assert.equal(resetAgain.status, 200);
    assert.equal(resetAgain.body.existed, false);
    assert.equal((await get(b.url, `${P}/demo/runs/${id1}`)).status, 404);

    // Clean up run 2
    assert.equal((await post(b.url, `${P}/demo/runs/${id2}/reset`, {}, H)).status, 200);
  });
});

test('in-flight advance cannot commit stage or return success if run is destroyed mid-execution', async () => {
  const m = new DemoManager();
  try {
    const run = await m.create();
    const r = run as unknown as { busy: boolean; next: number; stages: unknown[]; failed: boolean; destroyed: boolean; evidenceKey: EvidenceKey | null };
    const key = r.evidenceKey; assert.ok(key);

    const p = run.advance();
    while (!r.busy) await new Promise((res) => setImmediate(res));
    m.closeAll(); // simulates shutdown/forced destruction mid-flight

    await assert.rejects(
      () => p,
      (e: any) => { assert.equal(e.status, 404); assert.equal(e.code, 'NOT_FOUND'); return true; },
    );
    assert.equal(r.destroyed, true);
    assert.equal(r.stages.length, 0, 'destroyed run must not commit in-flight stage');
    assert.equal(r.next, 0, 'destroyed run must not increment stage counter');
    assert.equal(r.failed, false, 'destruction must not be recorded as a stage failure');
    assert.equal(r.evidenceKey, null, 'evidence key reference must be cleared');
    assert.ok(key.key.every((byte) => byte === 0), 'evidence key bytes must be zeroed');
  } finally { m.closeAll(); }
});
