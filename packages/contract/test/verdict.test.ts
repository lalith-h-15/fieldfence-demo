import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveVerdict } from '../src/index';

type In = Parameters<typeof deriveVerdict>[0];
const base = (): In => ({
  status_result: 'STATUS_MATCH', bola_result: 'NOT_APPLICABLE', operational_error: null, http: { status: 200 } as In['http'],
  bopla: { outcome: 'EVALUATED', drift_state: 'NO_DRIFT', breaches: [], drift: [] } as unknown as In['bopla'],
});
const mk = (f: (i: In) => void): In => { const i = base(); f(i); return i; };
const breach = (i: In) => { (i.bopla as { breaches: string[] }).breaches = ['risk_flag']; };
const drift = (i: In) => { (i.bopla as { drift_state: string }).drift_state = 'ALERT_DRIFT'; };

test('verdict truth table: each single condition', () => {
  assert.equal(deriveVerdict(base()), 'PASS');
  assert.equal(deriveVerdict(mk(breach)), 'CONFIRMED_BOPLA');
  assert.equal(deriveVerdict(mk(drift)), 'DRIFT', 'drift alone is never a security verdict');
  assert.equal(deriveVerdict(mk((i) => { i.status_result = 'BFLA_VIOLATION' as In['status_result']; })), 'BFLA_VIOLATION');
  assert.equal(deriveVerdict(mk((i) => { i.bola_result = 'BOLA_VIOLATION' as In['bola_result']; })), 'BOLA_VIOLATION');
  assert.equal(deriveVerdict(mk((i) => { i.status_result = 'STATUS_ASSERTION_FAILED' as In['status_result']; })), 'STATUS_ASSERTION_FAILED');
  assert.equal(deriveVerdict(mk((i) => { i.status_result = 'HTTP_SERVER_ERROR' as In['status_result']; i.http = { status: 500 } as In['http']; })), 'STATUS_ASSERTION_FAILED', '5xx is never BOPLA');
  assert.equal(deriveVerdict(mk((i) => { i.operational_error = { code: 'TIMEOUT', message: 'x' } as In['operational_error']; })), 'OPERATIONAL_ERROR');
  for (const outcome of ['NOT_ELIGIBLE', 'NOT_CONFIGURED']) assert.equal(deriveVerdict(mk((i) => { (i.bopla as { outcome: string }).outcome = outcome; })), 'NOT_EVALUATED');
  assert.equal(deriveVerdict(mk((i) => { (i.bopla as { outcome: string }).outcome = 'NOT_ELIGIBLE'; i.http = { status: 403 } as In['http']; })), 'PASS', 'a confirmed 4xx denial is a pass, not "not evaluated"');
});

test('verdict priority: breach > BFLA > BOLA > operational > status > drift', () => {
  const all = mk((i) => { breach(i); drift(i); i.status_result = 'BFLA_VIOLATION' as In['status_result']; i.bola_result = 'BOLA_VIOLATION' as In['bola_result']; i.operational_error = { code: 'TIMEOUT', message: 'y' } as In['operational_error']; });
  assert.equal(deriveVerdict(all), 'CONFIRMED_BOPLA');
  const noBreach = mk((i) => { drift(i); i.status_result = 'BFLA_VIOLATION' as In['status_result']; i.bola_result = 'BOLA_VIOLATION' as In['bola_result']; i.operational_error = { code: 'TIMEOUT', message: 'y' } as In['operational_error']; });
  assert.equal(deriveVerdict(noBreach), 'BFLA_VIOLATION');
  noBreach.status_result = 'STATUS_MATCH' as In['status_result']; assert.equal(deriveVerdict(noBreach), 'BOLA_VIOLATION');
  noBreach.bola_result = 'NOT_APPLICABLE' as In['bola_result']; assert.equal(deriveVerdict(noBreach), 'OPERATIONAL_ERROR');
  noBreach.operational_error = null; noBreach.status_result = 'STATUS_ASSERTION_FAILED' as In['status_result']; assert.equal(deriveVerdict(noBreach), 'STATUS_ASSERTION_FAILED');
  noBreach.status_result = 'STATUS_MATCH' as In['status_result']; assert.equal(deriveVerdict(noBreach), 'DRIFT');
});
