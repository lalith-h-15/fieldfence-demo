// Topology + analytics derived from REAL demo-run payloads fetched over HTTP from the real backend process.
// The pure derivation modules live in the dashboard package and are imported unchanged.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Stack } from './harness';
import { analyticsFor } from '../../dashboard/src/site/analytics';
import { nodeDetail, topologyFor } from '../../dashboard/src/site/topology';
import type { DemoEvent, Stage } from '../../dashboard/src/site/demoApi';

const stacks: Stack[] = [];
after(async () => { for (const s of stacks) await s.stopAll(); });
const H = { 'content-type': 'application/json', 'x-fieldfence-csrf': '1' };

async function boot() { const S = new Stack(); stacks.push(S); await S.init(); S.opts.allowedOrigins = `http://127.0.0.1:${S.backendPort}`; await S.startBackend(); return S; }
const post = (B: string, p: string) => fetch(B + p, { method: 'POST', headers: { ...H, origin: B } });
async function start(B: string): Promise<string> { return ((await (await post(B, '/api/public/v1/demo/runs')).json()) as any).run.id; }
async function advance(B: string, id: string): Promise<Stage> { const r = await post(B, `/api/public/v1/demo/runs/${id}/advance`); assert.equal(r.status, 200); return ((await r.json()) as any).stage; }
async function events(B: string, id: string): Promise<DemoEvent[]> { return ((await (await fetch(`${B}/api/public/v1/demo/runs/${id}`)).json()) as any).run.events; }
const tones = (t: ReturnType<typeof topologyFor>) => ({ n: Object.fromEntries(Object.values(t.nodes).map((x) => [x.id, x.active ? x.tone + '*' : x.tone])), e: Object.fromEntries(Object.values(t.edges).map((x) => [x.id, x.active ? x.tone + '*' : x.tone])) });

test('TOPOLOGY across the full real lifecycle: every stage lights the right components in the right colour', async () => {
  const S = await boot(); const B = S.backendUrl; const id = await start(B); const stages: Stage[] = [];
  const seen: ReturnType<typeof tones>[] = [];
  for (let i = 0; i < 7; i++) { stages.push(await advance(B, id)); seen.push(tones(topologyFor(stages, i))); }
  // 1 baseline: normal everywhere in the scan path, CI untouched
  assert.deepEqual(seen[0]!.e, { creds: 'normal*', req: 'normal*', res: 'normal*', eval: 'normal*', verdict: 'normal*', submit: 'normal*', gate: 'idle' });
  // 2 change: only the probe request is active; the response edge is AMBER (unexpected property); API node amber
  assert.equal(seen[1]!.e.res, 'warn*'); assert.equal(seen[1]!.e.req, 'normal*'); assert.equal(seen[1]!.n.api, 'warn*'); assert.equal(seen[1]!.e.eval, 'idle');
  // 3 evaluate: the response path is RED, from the real CONFIRMED_BOPLA count
  for (const k of ['res', 'eval', 'verdict', 'submit']) assert.equal(seen[2]!.e[k], 'bad*', k);
  assert.equal(seen[2]!.n.api, 'bad*'); assert.equal(seen[2]!.n.policy, 'bad*');
  const t3 = topologyFor(stages, 2); assert.ok(t3.path); assert.equal(t3.path!.property, 'risk_flag'); assert.equal(t3.path!.identity, 's101'); assert.deepEqual(t3.path!.steps, ['api', 'agent', 'policy', 'backend']);
  assert.match(t3.path!.reason, /EXPLICITLY_DENIED/);
  // 4 finding: backend red; 5 gate: CI red on the gate edge only
  assert.equal(seen[3]!.n.backend, 'bad*'); assert.equal(seen[3]!.e.submit, 'bad*');
  assert.equal(seen[4]!.n.ci, 'bad*'); assert.equal(seen[4]!.e.gate, 'bad*'); assert.equal(seen[4]!.n.api, 'warn', 'regression stays visible until fixed');
  // 6 fix: API green; failure not yet cleared in backend/CI (they still show the old result until re-check)
  assert.equal(seen[5]!.n.api, 'ok*'); assert.equal(seen[5]!.e.res, 'ok*'); assert.equal(seen[5]!.n.backend, 'bad'); assert.equal(seen[5]!.n.ci, 'bad');
  // 7 recheck: transition failure -> remediation: everything green, including the gate
  for (const k of ['res', 'eval', 'verdict', 'submit', 'gate']) assert.equal(seen[6]!.e[k], 'ok*', k);
  assert.equal(seen[6]!.n.backend, 'ok*'); assert.equal(seen[6]!.n.ci, 'ok*'); assert.equal(topologyFor(stages, 6).path, null);
  // finding display: backend node detail lists the real finding and the explanation only while the violation is live
  const ev = await events(B, id);
  const d4 = nodeDetail('backend', stages, 3, ev); assert.equal(d4.findings.length, 1); assert.equal(d4.findings[0]!.property_path, 'risk_flag'); assert.ok(d4.explain);
  assert.equal(nodeDetail('backend', stages, 6, ev).explain, null);
  // event -> node mapping: a node's events are exactly the events whose server-side actor is that node
  const dci = nodeDetail('ci', stages, 4, ev); assert.ok(dci.events.length >= 2); assert.ok(dci.events.every((e) => e.actor === 'ci' && e.stage === 'gate_fail'));
  assert.equal(nodeDetail('ci', stages, 2, ev).events.length, 0, 'CI has no events before the gate stage');
  assert.equal(nodeDetail('policy', stages, 2, ev).events.every((e) => e.actor === 'policy'), true);
});

test('ANALYTICS are exactly the real run data; replay yields identical figures; concurrent runs stay independent', async () => {
  const S = await boot(); const B = S.backendUrl;
  const ids = [await start(B), await start(B)]; const st: Stage[][] = [[], []];
  for (let i = 0; i < 7; i++) for (const k of [0, 1]) st[k]!.push(await advance(B, ids[k]!)); // interleaved advances on two live runs
  const evs = [await events(B, ids[0]!), await events(B, ids[1]!)];
  const A = [analyticsFor(st[0]!, evs[0]!), analyticsFor(st[1]!, evs[1]!)];
  const a = A[0]!;
  // request counts equal the number of real checks in each scan plus the two probe requests
  assert.deepEqual(a.scans.map((s) => s.total), [13, 13, 13]); assert.equal(a.requests.total, 13 * 3 + 2); assert.equal(a.requests.probeRequests, 2);
  assert.deepEqual(a.scans.map((s) => [s.pass, s.drift, s.confirmed]), [[13, 0, 0], [12, 0, 1], [13, 0, 0]]);
  for (const s of a.scans) assert.equal(s.pass + s.drift + s.confirmed + s.other, s.total);
  assert.equal(a.scans[1]!.forbidden, 1);
  // severity equals the backend's own finding records
  assert.deepEqual(a.severity.active, { HIGH: 1 }); assert.deepEqual(a.severity.resolved, { HIGH: 1 });
  // before / after comparison
  assert.equal(a.compare!.before.exit, 0); assert.equal(a.compare!.breach!.exit, 1); assert.equal(a.compare!.after!.exit, 0);
  assert.equal(a.compare!.breach!.activeFindings, 1); assert.equal(a.compare!.after!.activeFindings, 0);
  // timeline: active-findings step line follows the real stage payloads; every event plotted exists in the run's event log
  assert.deepEqual(a.timeline.findings.map((p) => p.active), [0, 0, 1, 1, 1, 1, 0]); assert.equal(a.timeline.events.length, evs[0]!.length);
  // consistency with a partial run: nothing is shown for stages that have not executed
  const early = analyticsFor(st[0]!.slice(0, 2), evs[0]!.filter((e) => ['run', 'baseline', 'change'].includes(e.stage)));
  assert.equal(early.requests.total, 14); assert.equal(early.compare!.breach, null); assert.equal(early.compare!.after, null); assert.deepEqual(early.severity.active, {});
  // concurrent run is independent and gives the same figures
  const strip = (x: typeof a) => JSON.stringify({ r: x.requests, s: x.scans, v: x.severity, c: x.compare, f: x.timeline.findings.map((p) => p.active) });
  assert.equal(strip(A[1]!), strip(a));
  assert.notEqual(st[0]![0]!.run_id, st[1]![0]!.run_id);
  // reset then replay: a fresh run reproduces the same analytics
  await post(B, `/api/public/v1/demo/runs/${ids[0]}/reset`);
  const id3 = await start(B); const st3: Stage[] = []; for (let i = 0; i < 7; i++) st3.push(await advance(B, id3));
  assert.equal(strip(analyticsFor(st3, await events(B, id3))), strip(a));
  assert.deepEqual(tones(topologyFor(st3, 2)), tones(topologyFor(st[0]!, 2)), 'replay produces the identical topology state');
});
