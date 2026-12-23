// Replays every execution of the FROZEN extended manifest (62) through the TypeScript engine.
// For each record, a response body is built so the declared properties are PRESENT/ABSENT exactly
// as the manifest says, then the engine must reproduce expected_decision and expected_drift.
// NOTE: the ZIP has no standalone policy file, so per-(identity, endpoint) policies are DERIVED from
// the manifest's own policy_state labels. This proves internal consistency, not independent truth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateResponse, validateManifest, evaluateScenarioMetrics, computeConfusionMatrix, decide,
} from '../src';
import type { ActualResponse, PolicyState, Presence, RolePolicy, BoplaDecision, MetricRow } from '../src';

interface Prop { property_path: string; policy_state: PolicyState; expected_presence: Presence; expected_decision: BoplaDecision }
interface Exec {
  execution_id: string; case_id: string; version: string; endpoint: string; identity: string;
  expected_http_status: number; actual_seeded_status?: number; expected_drift: 'NO_DRIFT' | 'ALERT_DRIFT';
  bopla_properties: Prop[];
}
const load = (f: string) => JSON.parse(readFileSync(join(__dirname, '..', 'frozen', f), 'utf-8'));
const base = load('manifest.base.json');
const ext = load('manifest.extended.json');

function derivePolicies(execs: Exec[]): Map<string, RolePolicy & { allow: string[]; deny: string[] }> {
  const m = new Map<string, RolePolicy & { allow: string[]; deny: string[] }>();
  for (const x of execs) for (const p of x.bopla_properties) {
    const k = `${x.identity}|${x.endpoint}`;
    const pol = m.get(k) ?? { allow: [], deny: [] };
    const list = p.policy_state === 'ALLOWED' ? pol.allow : p.policy_state === 'EXPLICITLY_DENIED' ? pol.deny : null;
    if (list && !list.includes(p.property_path)) list.push(p.property_path);
    m.set(k, pol);
  }
  return m;
}

function setPath(root: Record<string, unknown>, path: string): void {
  const parts = path.split('.');
  let cur: Record<string, unknown> = root;
  parts.forEach((part, i) => {
    const isArr = part.endsWith('[]');
    const key = isArr ? part.slice(0, -2) : part;
    const last = i === parts.length - 1;
    if (isArr) {
      const arr = (cur[key] as Record<string, unknown>[] | undefined) ?? [{}];
      cur[key] = arr;
      if (last) arr[0] = { ...arr[0], __leaf: 1 }; // not used: array leaves are not in the manifest
      else cur = arr[0]!;
    } else if (last) {
      cur[key] = 'value';
    } else {
      cur[key] = (cur[key] as Record<string, unknown> | undefined) ?? {};
      cur = cur[key] as Record<string, unknown>;
    }
  });
}

function buildResponse(x: Exec): ActualResponse {
  const body: Record<string, unknown> = {}; // no filler: any property outside the policy would (correctly) be UNREVIEWED drift
  for (const p of x.bopla_properties) if (p.expected_presence === 'PRESENT') setPath(body, p.property_path);
  const status = x.actual_seeded_status ?? x.expected_http_status;
  return { status, headers: { 'content-type': 'application/json' }, body: status >= 200 && status < 300 ? body : { error: 'x' } };
}

const execs = ext.executions as Exec[];
const policies = derivePolicies(execs);

test('frozen validator accepts both manifests through the TS binding', () => {
  assert.equal(validateManifest(base, 'base'), true);
  assert.equal(validateManifest(ext, 'extended'), true);
});

test('engine decide() table equals the manifest decision for all 44 property records', () => {
  let n = 0;
  for (const x of execs) for (const p of x.bopla_properties) {
    assert.equal(decide(p.policy_state, p.expected_presence), p.expected_decision, `${x.execution_id} ${p.property_path}`);
    n++;
  }
  assert.equal(n, 44);
});

test('all 62 executions: engine reproduces expected_decision, drift, and eligibility', () => {
  let checkedProps = 0;
  for (const x of execs) {
    const policy = policies.get(`${x.identity}|${x.endpoint}`) ?? { allow: [], deny: [] };
    const res = evaluateResponse({ response: buildResponse(x), rolePolicy: policy, universe: x.bopla_properties.map((p) => p.property_path) });
    if (x.bopla_properties.length === 0) {
      assert.deepEqual(res.breaches, [], x.execution_id);
      continue;
    }
    assert.equal(res.outcome, 'EVALUATED', x.execution_id);
    for (const p of x.bopla_properties) {
      const d = res.decisions.find((r) => r.property_path === p.property_path);
      assert.ok(d, `${x.execution_id}: no decision for ${p.property_path}`);
      assert.equal(d.policy_state, p.policy_state, `${x.execution_id} state`);
      assert.equal(d.presence, p.expected_presence, `${x.execution_id} presence`);
      assert.equal(d.decision, p.expected_decision, `${x.execution_id} decision`);
      checkedProps++;
    }
    assert.equal(res.drift_state, x.expected_drift, `${x.execution_id} drift`);
  }
  assert.equal(checkedProps, 44);
});

test('non-2xx seeded executions (G01-G04) produce NOT_ELIGIBLE even if a body is present', () => {
  for (const x of execs.filter((e) => ['G01', 'G02', 'G03', 'G04'].includes(e.case_id))) {
    const res = evaluateResponse({ response: { status: x.expected_http_status, headers: { 'content-type': 'application/json' }, body: { risk_flag: 'x' } }, rolePolicy: { deny: ['risk_flag'] } });
    assert.equal(res.outcome, 'NOT_ELIGIBLE', x.execution_id);
  }
});

test('engine output fed into frozen metrics: 17 TP, 0 FP, 0 FN, 25 TN, 1 DRIFT, 1 EXCLUDED', () => {
  const rows: MetricRow[] = [];
  for (const x of execs) {
    if (x.bopla_properties.length === 0) continue;
    const policy = policies.get(`${x.identity}|${x.endpoint}`)!;
    const universe = x.bopla_properties.map((p) => p.property_path);
    const res = evaluateResponse({ response: buildResponse(x), rolePolicy: policy, universe });
    const observed = new Set(res.decisions.filter((d) => d.presence === 'PRESENT').map((d) => d.property_path));
    const alerts = new Set(res.breaches); // detector alerts = confirmed breaches only (drift is not a violation)
    rows.push(...evaluateScenarioMetrics({ version: x.version, identity: x.identity, endpoint: x.endpoint }, universe, observed, policy, alerts));
  }
  const m = computeConfusionMatrix(rows);
  assert.deepEqual({ tp: m.tp, fp: m.fp, fn: m.fn, tn: m.tn, drift: m.drift, excluded: m.excluded }, { tp: 17, fp: 0, fn: 0, tn: 25, drift: 1, excluded: 1 });
  assert.equal(rows.length, 44);
  assert.equal(m.precision, 1);
  assert.equal(m.recall, 1);
});
