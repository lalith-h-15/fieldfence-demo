import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyBola, classifyStatus } from '../src/classify';
import { defaultManifestPath, endpointFromManifest } from '../src/benchmark';
import type { ManifestExec } from '../src/benchmark';

const manifest = JSON.parse(readFileSync(defaultManifestPath(), 'utf-8')) as { executions: ManifestExec[] };

test('classify: all 62 manifest records map to their declared status_result and bola_result', () => {
  assert.equal(manifest.executions.length, 62);
  for (const x of manifest.executions) {
    const ep = endpointFromManifest(x);
    const actual = { status: x.actual_seeded_status ?? x.expected_http_status };
    assert.equal(classifyStatus(actual, ep).statusResult, x.expected_status_result, `${x.execution_id} status`);
    assert.equal(classifyBola(actual, ep), x.expected_bola_result, `${x.execution_id} bola`);
  }
});

test('classify: transport errors are never a match or a denial', () => {
  const r = classifyStatus({ transportError: true }, { expected_status: 403, denial_scope: 'FUNCTION' });
  assert.equal(r.statusResult, 'TRANSPORT_ERROR');
  assert.equal(r.exitCode, 3);
  assert.equal(classifyBola({ transportError: true }, { object_access: 'FOREIGN' }), 'BOLA_INCONCLUSIVE');
});

test('classify: a 5xx is an error, not a match, even when the expectation was 403', () => {
  const r = classifyStatus({ status: 500 }, { expected_status: 403, denial_scope: 'FUNCTION' });
  assert.notEqual(r.statusResult, 'BFLA_DENIAL_CONFIRMED');
  assert.notEqual(r.exitCode, 0);
});

test('classify: FOREIGN object answered 200 is a BOLA violation', () => {
  assert.equal(classifyBola({ status: 200 }, { object_access: 'FOREIGN' }), 'BOLA_VIOLATION');
  assert.equal(classifyBola({ status: 403 }, { object_access: 'FOREIGN' }), 'BOLA_DENIAL_CONFIRMED');
});
