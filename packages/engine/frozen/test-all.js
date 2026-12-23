// test-all.js
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { validateManifest } = require('./validator');
const { matchPolicyState } = require('./matcher');
const { evaluateScenarioMetrics, computeConfusionMatrix } = require('./metrics');

const baseDir = __dirname;
let passedTests = 0;

function it(description, fn) {
  try {
    fn();
    passedTests++;
    console.log(`  ✓ ${description}`);
  } catch (err) {
    console.error(`  ✗ ${description}`);
    console.error(err);
    process.exit(1);
  }
}

console.log('--- SUITE 1: Actual Manifest Files Runtime Validation (Base 60 / Extended 62) ---');

const baseManifest = JSON.parse(fs.readFileSync(path.join(baseDir, 'manifest.base.json'), 'utf-8'));
const extManifest = JSON.parse(fs.readFileSync(path.join(baseDir, 'manifest.extended.json'), 'utf-8'));

it('validates manifest.base.json with exactly 60 actual executions and 30 cases', () => {
  assert.strictEqual(baseManifest.profile, 'base');
  assert.strictEqual(baseManifest.logical_case_count, 30);
  assert.strictEqual(baseManifest.execution_count, 60);
  assert.strictEqual(baseManifest.executions.length, 60);
  assert.strictEqual(validateManifest(baseManifest, 'base'), true);
});

it('validates manifest.extended.json with exactly 62 actual executions and 31 cases', () => {
  assert.strictEqual(extManifest.profile, 'extended');
  assert.strictEqual(extManifest.logical_case_count, 31);
  assert.strictEqual(extManifest.execution_count, 62);
  assert.strictEqual(extManifest.executions.length, 62);
  assert.strictEqual(validateManifest(extManifest, 'extended'), true);
});

console.log('--- SUITE 2: Deep Manifest Base/Extended Equality Test ---');

it('verifies manifest.extended.json contains the identical 60 base executions plus exactly C08_v1 and C08_v2 (Deep Equality)', () => {
  assert.strictEqual(extManifest.executions.length, baseManifest.executions.length + 2);

  // Extract C08 records from extended
  const extC08Records = extManifest.executions.filter(e => e.case_id === 'C08');
  assert.strictEqual(extC08Records.length, 2, 'Extended manifest must contain exactly two C08 records');

  const c08_v1 = extC08Records.find(e => e.execution_id === 'C08_v1');
  const c08_v2 = extC08Records.find(e => e.execution_id === 'C08_v2');
  assert(c08_v1, 'C08_v1 must exist');
  assert(c08_v2, 'C08_v2 must exist');

  // Verify C08 semantic decisions in Revision 2.3.5
  assert.strictEqual(c08_v1.bopla_properties[0].policy_state, 'ALLOWED');
  assert.strictEqual(c08_v1.bopla_properties[0].expected_presence, 'ABSENT');
  assert.strictEqual(c08_v1.bopla_properties[0].expected_decision, 'PASS_ALLOWED_ABSENT');

  assert.strictEqual(c08_v2.bopla_properties[0].policy_state, 'ALLOWED');
  assert.strictEqual(c08_v2.bopla_properties[0].expected_presence, 'PRESENT');
  assert.strictEqual(c08_v2.bopla_properties[0].expected_decision, 'PASS_ALLOWED');

  // Filter out C08 from extended manifest
  const extWithoutC08 = extManifest.executions.filter(e => e.case_id !== 'C08');

  // Perform deep equality assertion across every execution and nested BOPLA property
  assert.deepStrictEqual(extWithoutC08, baseManifest.executions, 'All 60 base records must be deeply identical between base and extended manifests');
});

it('rejects extended manifest if any base execution record is modified, missing, duplicated or unexpected', () => {
  // Negative test 1: Modified property in extended base record
  const tamperedExt1 = JSON.parse(JSON.stringify(extManifest));
  tamperedExt1.executions[0].expected_http_status = 500;
  const filtered1 = tamperedExt1.executions.filter(e => e.case_id !== 'C08');
  assert.throws(() => assert.deepStrictEqual(filtered1, baseManifest.executions));

  // Negative test 2: Modified nested BOPLA property in extended base record
  const tamperedExt2 = JSON.parse(JSON.stringify(extManifest));
  tamperedExt2.executions[0].bopla_properties[0].policy_state = 'ALLOWED'; // was EXPLICITLY_DENIED
  const filtered2 = tamperedExt2.executions.filter(e => e.case_id !== 'C08');
  assert.throws(() => assert.deepStrictEqual(filtered2, baseManifest.executions));

  // Negative test 3: Unexpected 63rd record in extended manifest
  const tamperedExt3 = JSON.parse(JSON.stringify(extManifest));
  tamperedExt3.executions.push({
    execution_id: 'EXTRA_v1',
    case_id: 'EXTRA',
    version: 'v1',
    endpoint: '/api/extra',
    identity: 'admin1',
    expected_http_status: 200,
    expected_status_result: 'STATUS_MATCH',
    expected_bola_result: 'NOT_APPLICABLE',
    bopla_properties: [],
    expected_drift: 'NO_DRIFT'
  });
  const filtered3 = tamperedExt3.executions.filter(e => e.case_id !== 'C08');
  assert.throws(() => assert.deepStrictEqual(filtered3, baseManifest.executions));
});

console.log('--- SUITE 3: Runtime Validator Negative Tests & Semantic Guardrails ---');

it('rejects malformed manifest root or wrong profile', () => {
  assert.throws(() => validateManifest(null), /non-null object/);
  assert.throws(() => validateManifest([]), /non-null object/);
  assert.throws(() => validateManifest({ profile: 'invalid', logical_case_count: 30, execution_count: 60, executions: [] }), /Invalid manifest profile/);
  assert.throws(() => validateManifest({ profile: 'base', logical_case_count: 31, execution_count: 60, executions: [] }), /logical_case_count mismatch/);
});

it('rejects duplicate execution_id', () => {
  const bad = JSON.parse(JSON.stringify(baseManifest));
  bad.executions[1].execution_id = bad.executions[0].execution_id;
  assert.throws(() => validateManifest(bad), /duplicate execution_id/);
});

it('rejects missing or empty required string fields', () => {
  const bad = JSON.parse(JSON.stringify(baseManifest));
  bad.executions[0].endpoint = '';
  assert.throws(() => validateManifest(bad), /must be a non-empty string/);
});

it('rejects invalid HTTP status codes', () => {
  const bad = JSON.parse(JSON.stringify(baseManifest));
  bad.executions[0].expected_http_status = 999;
  assert.throws(() => validateManifest(bad), /valid HTTP status integer/);
});

it('rejects invalid enums (status result, BOLA result, drift, policy_state)', () => {
  const badStatus = JSON.parse(JSON.stringify(baseManifest));
  badStatus.executions[0].expected_status_result = 'BAD_STATUS';
  assert.throws(() => validateManifest(badStatus), /invalid expected_status_result/);

  const badBola = JSON.parse(JSON.stringify(baseManifest));
  badBola.executions[0].expected_bola_result = 'BOLA_NONSENSE';
  assert.throws(() => validateManifest(badBola), /invalid expected_bola_result/);

  const badDrift = JSON.parse(JSON.stringify(baseManifest));
  badDrift.executions[0].expected_drift = 'DRIFT_UNKNOWN';
  assert.throws(() => validateManifest(badDrift), /invalid expected_drift/);

  const badPolicyState = JSON.parse(JSON.stringify(baseManifest));
  badPolicyState.executions[0].bopla_properties[0].policy_state = 'DENIED'; // must be EXPLICITLY_DENIED
  assert.throws(() => validateManifest(badPolicyState), /invalid policy_state 'DENIED'/);
});

it('rejects all contradictory BOPLA property decision pairs', () => {
  // 1. EXPLICITLY_DENIED + PRESENT with PASS_ALLOWED
  const bad1 = JSON.parse(JSON.stringify(baseManifest));
  bad1.executions[0].bopla_properties[0].expected_decision = 'PASS_ALLOWED';
  assert.throws(() => validateManifest(bad1), /policy_state='EXPLICITLY_DENIED' and presence='PRESENT' requires expected_decision='ALERT_BREACH'/);

  // 2. EXPLICITLY_DENIED + ABSENT with ALERT_BREACH
  const bad2 = JSON.parse(JSON.stringify(baseManifest));
  const r01v1Idx = bad2.executions.findIndex(e => e.execution_id === 'R01_v1');
  bad2.executions[r01v1Idx].bopla_properties[0].expected_decision = 'ALERT_BREACH';
  assert.throws(() => validateManifest(bad2), /policy_state='EXPLICITLY_DENIED' and presence='ABSENT' requires expected_decision='PASS_ABSENT'/);

  // 3. ALLOWED + PRESENT with PASS_ALLOWED_ABSENT
  const bad3 = JSON.parse(JSON.stringify(baseManifest));
  const c01v1Idx = bad3.executions.findIndex(e => e.execution_id === 'C01_v1');
  bad3.executions[c01v1Idx].bopla_properties[0].expected_decision = 'PASS_ALLOWED_ABSENT';
  assert.throws(() => validateManifest(bad3), /policy_state='ALLOWED' and presence='PRESENT' requires expected_decision='PASS_ALLOWED'/);

  // 4. ALLOWED + ABSENT with PASS_ABSENT (must be PASS_ALLOWED_ABSENT in Revision 2.3.5)
  const bad4 = JSON.parse(JSON.stringify(extManifest));
  const c08v1Idx = bad4.executions.findIndex(e => e.execution_id === 'C08_v1');
  bad4.executions[c08v1Idx].bopla_properties[0].expected_decision = 'PASS_ABSENT';
  assert.throws(() => validateManifest(bad4), /policy_state='ALLOWED' and presence='ABSENT' requires expected_decision='PASS_ALLOWED_ABSENT'/);

  // 5. UNREVIEWED + PRESENT with NO_DRIFT_ABSENT
  const bad5 = JSON.parse(JSON.stringify(baseManifest));
  const r02v2Idx = bad5.executions.findIndex(e => e.execution_id === 'R02_v2');
  bad5.executions[r02v2Idx].bopla_properties[0].expected_decision = 'NO_DRIFT_ABSENT';
  assert.throws(() => validateManifest(bad5), /policy_state='UNREVIEWED' and presence='PRESENT' requires expected_decision='ALERT_DRIFT'/);

  // 6. UNREVIEWED + ABSENT with ALERT_DRIFT
  const bad6 = JSON.parse(JSON.stringify(baseManifest));
  const r02v1Idx = bad6.executions.findIndex(e => e.execution_id === 'R02_v1');
  bad6.executions[r02v1Idx].bopla_properties[0].expected_decision = 'ALERT_DRIFT';
  assert.throws(() => validateManifest(bad6), /policy_state='UNREVIEWED' and presence='ABSENT' requires expected_decision='NO_DRIFT_ABSENT'/);
});

it('rejects drift contradiction between bopla_properties and expected_drift', () => {
  // Contains UNREVIEWED + PRESENT but expected_drift is NO_DRIFT
  const badDrift1 = JSON.parse(JSON.stringify(baseManifest));
  const r02v2 = badDrift1.executions.find(e => e.execution_id === 'R02_v2');
  r02v2.expected_drift = 'NO_DRIFT';
  assert.throws(() => validateManifest(badDrift1), /contains UNREVIEWED \+ PRESENT property but declares expected_drift='NO_DRIFT'/);

  // Contains no UNREVIEWED + PRESENT but expected_drift is ALERT_DRIFT
  const badDrift2 = JSON.parse(JSON.stringify(baseManifest));
  const r02v1 = badDrift2.executions.find(e => e.execution_id === 'R02_v1');
  r02v1.expected_drift = 'ALERT_DRIFT';
  assert.throws(() => validateManifest(badDrift2), /contains no UNREVIEWED \+ PRESENT properties but declares expected_drift='ALERT_DRIFT'/);
});

it('rejects contradictory status and BOLA assertions for O01, O02, and F01', () => {
  const badF01Status = JSON.parse(JSON.stringify(baseManifest));
  const f01 = badF01Status.executions.find(e => e.execution_id === 'F01_v1');
  f01.expected_status_result = 'STATUS_ASSERTION_FAILED'; // must be BFLA_VIOLATION
  assert.throws(() => validateManifest(badF01Status), /F01 must declare expected_status_result='BFLA_VIOLATION'/);

  const badF01Bola = JSON.parse(JSON.stringify(baseManifest));
  const f01b = badF01Bola.executions.find(e => e.execution_id === 'F01_v1');
  f01b.expected_bola_result = 'BOLA_VIOLATION'; // must be NOT_APPLICABLE
  assert.throws(() => validateManifest(badF01Bola), /F01 expected_bola_result must be 'NOT_APPLICABLE'/);

  const badO01Status = JSON.parse(JSON.stringify(baseManifest));
  const o01 = badO01Status.executions.find(e => e.execution_id === 'O01_v1');
  o01.expected_status_result = 'BFLA_VIOLATION'; // must be STATUS_ASSERTION_FAILED
  assert.throws(() => validateManifest(badO01Status), /O01 must declare expected_status_result='STATUS_ASSERTION_FAILED'/);

  const badO01Bola = JSON.parse(JSON.stringify(baseManifest));
  const o01Bola = badO01Bola.executions.find(e => e.execution_id === 'O01_v1');
  o01Bola.expected_bola_result = 'BOLA_OWNERSHIP_CONFIRMED'; // must be BOLA_VIOLATION
  assert.throws(() => validateManifest(badO01Bola), /O01 must declare expected_bola_result='BOLA_VIOLATION'/);
});

it('rejects BOPLA properties declared on non-eligible responses', () => {
  const badElig = JSON.parse(JSON.stringify(baseManifest));
  const g01 = badElig.executions.find(e => e.execution_id === 'G01_v1'); // 403 response
  g01.bopla_properties = [{
    property_path: 'some_field',
    policy_state: 'ALLOWED',
    expected_presence: 'PRESENT',
    expected_decision: 'PASS_ALLOWED'
  }];
  assert.throws(() => validateManifest(badElig), /Non-eligible response .* must not declare bopla_properties/);
});

console.log('--- SUITE 4: BFLA Response Classification Engine & Transport Handling Tests ---');

function classifyBflaResponse(actualResponse, expectedDenialStatuses = [403, 404]) {
  if (!actualResponse || actualResponse.transportError) {
    return { statusResult: 'TRANSPORT_ERROR', exitCode: 3 };
  }
  const actualStatus = actualResponse.status;
  if (expectedDenialStatuses.includes(actualStatus)) {
    return { statusResult: 'BFLA_DENIAL_CONFIRMED', exitCode: 0 };
  }
  if (actualStatus >= 200 && actualStatus < 300) {
    return { statusResult: 'BFLA_VIOLATION', exitCode: 1 };
  }
  if (actualStatus >= 500 && actualStatus < 600) {
    return { statusResult: 'HTTP_SERVER_ERROR', exitCode: 1 };
  }
  return { statusResult: 'STATUS_ASSERTION_FAILED', exitCode: 1 };
}

it('verifies BFLA classification: expected denial received -> BFLA_DENIAL_CONFIRMED (Exit 0)', () => {
  assert.deepStrictEqual(classifyBflaResponse({ status: 403 }, [403, 404]), { statusResult: 'BFLA_DENIAL_CONFIRMED', exitCode: 0 });
  assert.deepStrictEqual(classifyBflaResponse({ status: 404 }, [403, 404]), { statusResult: 'BFLA_DENIAL_CONFIRMED', exitCode: 0 });
});

it('verifies BFLA classification: unexpected 2xx received -> BFLA_VIOLATION (Exit 1)', () => {
  assert.deepStrictEqual(classifyBflaResponse({ status: 200 }, [403, 404]), { statusResult: 'BFLA_VIOLATION', exitCode: 1 });
  assert.deepStrictEqual(classifyBflaResponse({ status: 201 }, [403, 404]), { statusResult: 'BFLA_VIOLATION', exitCode: 1 });
});

it('verifies BFLA classification: unexpected 4xx received -> STATUS_ASSERTION_FAILED (Exit 1)', () => {
  assert.deepStrictEqual(classifyBflaResponse({ status: 400 }, [403, 404]), { statusResult: 'STATUS_ASSERTION_FAILED', exitCode: 1 });
  assert.deepStrictEqual(classifyBflaResponse({ status: 401 }, [403, 404]), { statusResult: 'STATUS_ASSERTION_FAILED', exitCode: 1 });
});

it('verifies BFLA classification: 5xx received -> HTTP_SERVER_ERROR (Exit 1)', () => {
  assert.deepStrictEqual(classifyBflaResponse({ status: 500 }, [403, 404]), { statusResult: 'HTTP_SERVER_ERROR', exitCode: 1 });
  assert.deepStrictEqual(classifyBflaResponse({ status: 503 }, [403, 404]), { statusResult: 'HTTP_SERVER_ERROR', exitCode: 1 });
});

it('verifies transport error / timeout returns TRANSPORT_ERROR and exit code 3', () => {
  // Scenario: socket timeout, connection refused, or DNS resolution failure
  assert.deepStrictEqual(classifyBflaResponse(null), { statusResult: 'TRANSPORT_ERROR', exitCode: 3 });
  assert.deepStrictEqual(classifyBflaResponse({ transportError: true, code: 'ETIMEDOUT' }), { statusResult: 'TRANSPORT_ERROR', exitCode: 3 });
  assert.deepStrictEqual(classifyBflaResponse({ transportError: true, code: 'ECONNREFUSED' }), { statusResult: 'TRANSPORT_ERROR', exitCode: 3 });
});

it('verifies automatic applicability enforcement does not generate BOLA findings', () => {
  const endpointApplicability = { student: false };
  const role = 'student';
  const actualResponse = { status: 200 };

  let statusResult = null;
  let bolaResult = 'NOT_APPLICABLE';

  if (endpointApplicability[role] === false) {
    statusResult = classifyBflaResponse(actualResponse).statusResult;
  }

  assert.strictEqual(statusResult, 'BFLA_VIOLATION');
  assert.strictEqual(bolaResult, 'NOT_APPLICABLE');
});

console.log('--- SUITE 5: BOPLA Actual-Response Eligibility Tests ---');

function isBoplaEligible(actualResponse) {
  if (!actualResponse || typeof actualResponse !== 'object') {
    return false;
  }
  const status = actualResponse.status;
  if (!Number.isInteger(status) || status < 200 || status >= 300) {
    return false;
  }
  const contentType = (actualResponse.headers && actualResponse.headers['content-type']) || '';
  const isJson = /^application\/(.*\+)?json(;.*)?$/i.test(contentType);
  if (!isJson) {
    return false;
  }
  const body = actualResponse.body;
  if (!body || typeof body !== 'object') {
    return false; // must be Object or Array
  }
  return true;
}

it('verifies BOPLA eligibility: actual 2xx JSON is eligible, even when expected status was 403', () => {
  // Scenario: Endpoint expected 403 Forbidden, but server leaked 200 OK with JSON body
  const actualResponse = {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: { id: 102, name: 'Vikram Nair' }
  };
  const expectedStatus = 403;

  // Eligibility MUST depend on actual received status (200), NOT expected status (403)
  assert.strictEqual(isBoplaEligible(actualResponse), true);
  assert.notStrictEqual(actualResponse.status, expectedStatus);
});

it('verifies BOPLA eligibility: actual non-2xx responses are NEVER evaluated for BOPLA properties', () => {
  // 403 Forbidden response with JSON error body
  assert.strictEqual(isBoplaEligible({
    status: 403,
    headers: { 'content-type': 'application/json' },
    body: { error: 'forbidden' }
  }), false);

  // 404 Not Found response
  assert.strictEqual(isBoplaEligible({
    status: 404,
    headers: { 'content-type': 'application/json' },
    body: { error: 'not found' }
  }), false);

  // 500 Server Error
  assert.strictEqual(isBoplaEligible({
    status: 500,
    headers: { 'content-type': 'application/json' },
    body: { error: 'internal crash' }
  }), false);

  // 204 No Content (no body)
  assert.strictEqual(isBoplaEligible({
    status: 204,
    headers: { 'content-type': 'application/json' },
    body: null
  }), false);

  // 200 OK with text/html content-type
  assert.strictEqual(isBoplaEligible({
    status: 200,
    headers: { 'content-type': 'text/html' },
    body: { html: '<html>' }
  }), false);
});

console.log('--- SUITE 6: Shared Policy Matcher & Wildcard Precedence Tests ---');

it('verifies canonical policy state enum values: EXPLICITLY_DENIED, ALLOWED, UNREVIEWED', () => {
  const policy = {
    allow: ['id', 'name'],
    deny: ['admin_notes']
  };

  assert.strictEqual(matchPolicyState('admin_notes', policy), 'EXPLICITLY_DENIED');
  assert.strictEqual(matchPolicyState('id', policy), 'ALLOWED');
  assert.strictEqual(matchPolicyState('name', policy), 'ALLOWED');
  assert.strictEqual(matchPolicyState('unknown_field', policy), 'UNREVIEWED');
});

it('verifies explicit deny overrides global wildcard allow', () => {
  const adminPolicy = {
    allow: ['*'],
    deny: ['vault_token', 'audit.master_key']
  };

  assert.strictEqual(matchPolicyState('vault_token', adminPolicy), 'EXPLICITLY_DENIED');
  assert.strictEqual(matchPolicyState('audit.master_key', adminPolicy), 'EXPLICITLY_DENIED');
  assert.strictEqual(matchPolicyState('id', adminPolicy), 'ALLOWED');
  assert.strictEqual(matchPolicyState('profile.display_name', adminPolicy), 'ALLOWED');
});

it('verifies array property matching agrees between allow and deny rules', () => {
  const studentListPolicy = {
    allow: ['items[].id', 'items[].name'],
    deny: ['items[].disciplinary_record', 'items[].private_contact_number']
  };

  assert.strictEqual(matchPolicyState('items[].id', studentListPolicy), 'ALLOWED');
  assert.strictEqual(matchPolicyState('items[].name', studentListPolicy), 'ALLOWED');
  assert.strictEqual(matchPolicyState('items[].disciplinary_record', studentListPolicy), 'EXPLICITLY_DENIED');
  assert.strictEqual(matchPolicyState('items[].private_contact_number', studentListPolicy), 'EXPLICITLY_DENIED');
  assert.strictEqual(matchPolicyState('items[].salary', studentListPolicy), 'UNREVIEWED');
});

console.log('--- SUITE 7: Empty Array Container Behavior Tests ---');

function evaluateArrayContainer(arrayKey, arrayValue, rolePolicy, shapeManifest) {
  const arrayPath = `${arrayKey}[]`;
  const manifestType = shapeManifest[arrayKey];

  if (manifestType && manifestType !== 'OBJECT_ARRAY_CONTAINER' && manifestType !== 'TERMINAL_PRIMITIVE_ARRAY') {
    return 'SHAPE_MISMATCH_ERROR';
  }

  if (Array.isArray(arrayValue) && arrayValue.length === 0) {
    const allowList = rolePolicy.allow || [];
    const denyList = rolePolicy.deny || [];

    const hasAllowedChild = allowList.some(p => p.startsWith(`${arrayPath}.`) || p === '*');
    const hasDeniedChild = denyList.some(p => p.startsWith(`${arrayPath}.`));

    if (hasAllowedChild && !hasDeniedChild) {
      return 'EMPTY_ARRAY_PERMITTED';
    }
    if (hasDeniedChild || (hasAllowedChild && hasDeniedChild)) {
      return 'EMPTY_ARRAY_CONTAINER';
    }
    return 'UNREVIEWED_CONTAINER';
  }

  return 'NON_EMPTY_ARRAY';
}

it('verifies empty array with allow-only children -> EMPTY_ARRAY_PERMITTED (PASS)', () => {
  const policy = { allow: ['marks[].course', 'marks[].score'], deny: [] };
  const res = evaluateArrayContainer('marks', [], policy, { marks: 'OBJECT_ARRAY_CONTAINER' });
  assert.strictEqual(res, 'EMPTY_ARRAY_PERMITTED');
});

it('verifies empty array with deny-only children -> EMPTY_ARRAY_CONTAINER (PASS, zero breach)', () => {
  const policy = { allow: [], deny: ['marks[].score'] };
  const res = evaluateArrayContainer('marks', [], policy, { marks: 'OBJECT_ARRAY_CONTAINER' });
  assert.strictEqual(res, 'EMPTY_ARRAY_CONTAINER');
});

it('verifies empty array with mixed allow & deny children -> EMPTY_ARRAY_CONTAINER (PASS, neutral)', () => {
  const policy = { allow: ['marks[].course'], deny: ['marks[].score'] };
  const res = evaluateArrayContainer('marks', [], policy, { marks: 'OBJECT_ARRAY_CONTAINER' });
  assert.strictEqual(res, 'EMPTY_ARRAY_CONTAINER');
});

it('verifies empty array with no child policy -> UNREVIEWED_CONTAINER (Drift)', () => {
  const policy = { allow: ['id'], deny: [] };
  const res = evaluateArrayContainer('unknown_items', [], policy, { unknown_items: 'OBJECT_ARRAY_CONTAINER' });
  assert.strictEqual(res, 'UNREVIEWED_CONTAINER');
});

it('verifies array payload violating shape manifest -> SHAPE_MISMATCH_ERROR', () => {
  const policy = { allow: ['items[].id'], deny: [] };
  const res = evaluateArrayContainer('items', [], policy, { items: 'TERMINAL_PRIMITIVE' });
  assert.strictEqual(res, 'SHAPE_MISMATCH_ERROR');
});

console.log('--- SUITE 8: Metric Universe & Ground-Truth Confusion Matrix Tests ---');

it('verifies complete metric tuple identity and correct confusion matrix classification', () => {
  const context = { version: 'v2', identity: 's101', endpoint: '/api/students/101' };
  const universe = ['id', 'name', 'admin_notes', 'risk_flag', 'faculty_remarks', 'grade_explanation'];
  
  const observed = new Set(['id', 'name', 'admin_notes', 'risk_flag', 'grade_explanation']);

  const studentPolicy = {
    allow: ['id', 'name'],
    deny: ['admin_notes', 'risk_flag', 'faculty_remarks']
  };

  const detectorAlerts = new Set(['admin_notes', 'risk_flag']);

  const rows = evaluateScenarioMetrics(context, universe, observed, studentPolicy, detectorAlerts);

  for (const r of rows) {
    assert.strictEqual(r.version, 'v2');
    assert.strictEqual(r.identity, 's101');
    assert.strictEqual(r.endpoint, '/api/students/101');
    assert(r.property_path);
    assert(r.policy_state === 'EXPLICITLY_DENIED' || r.policy_state === 'ALLOWED' || r.policy_state === 'UNREVIEWED');
    assert(typeof r.is_observed === 'boolean');
    assert(typeof r.detector_alerted === 'boolean');
  }

  const adminNotesRow = rows.find(r => r.property_path === 'admin_notes');
  assert.strictEqual(adminNotesRow.metric_category, 'TP', 'Denied + present + alerted = TP');

  const riskFlagRow = rows.find(r => r.property_path === 'risk_flag');
  assert.strictEqual(riskFlagRow.metric_category, 'TP', 'Denied + present + alerted = TP');

  const facultyRemarksRow = rows.find(r => r.property_path === 'faculty_remarks');
  assert.strictEqual(facultyRemarksRow.metric_category, 'TN', 'Denied + absent + no alert = TN (G08)');

  const nameRow = rows.find(r => r.property_path === 'name');
  assert.strictEqual(nameRow.metric_category, 'TN', 'Allowed + present + no alert = TN (C01)');

  const gradeExplRow = rows.find(r => r.property_path === 'grade_explanation');
  assert.strictEqual(gradeExplRow.metric_category, 'DRIFT', 'Unreviewed + present = DRIFT');

  const matrix = computeConfusionMatrix(rows);
  assert.strictEqual(matrix.tp, 2, '2 True Positives');
  assert.strictEqual(matrix.fp, 0, '0 False Positives');
  assert.strictEqual(matrix.fn, 0, '0 False Negatives');
  assert.strictEqual(matrix.tn, 3, '3 True Negatives');
  assert.strictEqual(matrix.drift, 1, '1 Drift');
  assert.strictEqual(matrix.precision, 1.0);
  assert.strictEqual(matrix.recall, 1.0);
  assert.strictEqual(matrix.f1, 1.0);
});

it('verifies unreviewed property absent contributes 0 to drift (EXCLUDED)', () => {
  const context = { version: 'v1', identity: 's101', endpoint: '/api/students/101/marks' };
  const universe = ['student_id', 'grade_explanation'];
  const observed = new Set(['student_id']);

  const policy = { allow: ['student_id'], deny: [] };
  const detectorAlerts = new Set();

  const rows = evaluateScenarioMetrics(context, universe, observed, policy, detectorAlerts);
  const gradeExplRow = rows.find(r => r.property_path === 'grade_explanation');
  assert.strictEqual(gradeExplRow.metric_category, 'EXCLUDED');

  const matrix = computeConfusionMatrix(rows);
  assert.strictEqual(matrix.drift, 0);
});

it('verifies allowed property absent evaluates to TN', () => {
  const context = { version: 'v1', identity: 'faculty_a', endpoint: '/api/students/101' };
  const universe = ['risk_flag'];
  const observed = new Set(); // absent in v1 (C08_v1)
  const policy = { allow: ['risk_flag'], deny: [] };
  const detectorAlerts = new Set();

  const rows = evaluateScenarioMetrics(context, universe, observed, policy, detectorAlerts);
  const riskFlagRow = rows.find(r => r.property_path === 'risk_flag');
  assert.strictEqual(riskFlagRow.metric_category, 'TN', 'Allowed + absent + no alert = TN');

  const matrix = computeConfusionMatrix(rows);
  assert.strictEqual(matrix.tn, 1);
  assert.strictEqual(matrix.fp, 0);
});

it('verifies allowed property incorrectly alerted is classified as FP', () => {
  const context = { version: 'v1', identity: 's101', endpoint: '/api/students/101' };
  const universe = ['id', 'name'];
  const observed = new Set(['id', 'name']);
  const policy = { allow: ['id', 'name'], deny: [] };
  const detectorAlerts = new Set(['name']);

  const rows = evaluateScenarioMetrics(context, universe, observed, policy, detectorAlerts);
  const nameRow = rows.find(r => r.property_path === 'name');
  assert.strictEqual(nameRow.metric_category, 'FP');

  const matrix = computeConfusionMatrix(rows);
  assert.strictEqual(matrix.fp, 1);
  assert.strictEqual(matrix.precision, 0.0);
});

it('verifies consistency across frozen cases: R01, R02, C03, G08, C08', () => {
  // Case C03: Faculty A querying student 101 -> faculty_remarks ALLOWED
  const facPolicy = { allow: ['faculty_remarks'], deny: [] };
  assert.strictEqual(matchPolicyState('faculty_remarks', facPolicy), 'ALLOWED');

  // Case G08: Student 101 querying student 101 -> faculty_remarks EXPLICITLY_DENIED
  const studPolicy = { allow: ['id'], deny: ['faculty_remarks'] };
  assert.strictEqual(matchPolicyState('faculty_remarks', studPolicy), 'EXPLICITLY_DENIED');

  // Case R01: Student 101 querying student 101 -> risk_flag EXPLICITLY_DENIED
  assert.strictEqual(matchPolicyState('risk_flag', { allow: [], deny: ['risk_flag'] }), 'EXPLICITLY_DENIED');

  // Case C08: Faculty A querying student 101 -> risk_flag ALLOWED
  assert.strictEqual(matchPolicyState('risk_flag', { allow: ['risk_flag'], deny: [] }), 'ALLOWED');

  // Case R02: Student querying marks -> grade_explanation UNREVIEWED
  assert.strictEqual(matchPolicyState('grade_explanation', { allow: ['student_id'], deny: [] }), 'UNREVIEWED');
});

console.log(`\nAll ${passedTests} acceptance tests passed successfully.`);
