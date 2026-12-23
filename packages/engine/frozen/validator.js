// validator.js
'use strict';

const VALID_STATUS_RESULTS = new Set([
  'STATUS_MATCH',
  'STATUS_ASSERTION_FAILED',
  'BFLA_VIOLATION',
  'BFLA_DENIAL_CONFIRMED',
  'HTTP_SERVER_ERROR',
  'TRANSPORT_ERROR'
]);

const VALID_BOLA_RESULTS = new Set([
  'BOLA_OWNERSHIP_CONFIRMED',
  'BOLA_DENIAL_CONFIRMED',
  'BOLA_VIOLATION',
  'BOLA_ANOMALOUS_OBJECT',
  'BOLA_INCONCLUSIVE',
  'NOT_APPLICABLE'
]);

const VALID_DRIFT_VALUES = new Set([
  'NO_DRIFT',
  'ALERT_DRIFT'
]);

// Canonical PolicyState enum
const VALID_POLICY_STATES = new Set([
  'EXPLICITLY_DENIED',
  'ALLOWED',
  'UNREVIEWED'
]);

const VALID_PRESENCE = new Set([
  'PRESENT',
  'ABSENT'
]);

// Exact 6 BOPLA decisions in Revision 2.3.5
const VALID_BOPLA_DECISIONS = new Set([
  'ALERT_BREACH',        // EXPLICITLY_DENIED + PRESENT
  'PASS_ABSENT',        // EXPLICITLY_DENIED + ABSENT
  'PASS_ALLOWED',       // ALLOWED + PRESENT
  'PASS_ALLOWED_ABSENT',// ALLOWED + ABSENT
  'ALERT_DRIFT',        // UNREVIEWED + PRESENT
  'NO_DRIFT_ABSENT'     // UNREVIEWED + ABSENT
]);

const BASE_LOGICAL_CASES = [
  'P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08',
  'F01', 'O01', 'O02', 'R01', 'R02',
  'C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07',
  'OC1', 'OC2',
  'G01', 'G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08'
];

const EXTENDED_LOGICAL_CASES = [
  ...BASE_LOGICAL_CASES,
  'C08'
];

function validateManifest(manifest, expectedProfile = null) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Manifest root must be a non-null object');
  }

  // Profile validation
  if (manifest.profile !== 'base' && manifest.profile !== 'extended') {
    throw new Error(`Invalid manifest profile: '${manifest.profile}'. Must be 'base' or 'extended'`);
  }
  if (expectedProfile && manifest.profile !== expectedProfile) {
    throw new Error(`Profile mismatch: expected '${expectedProfile}', got '${manifest.profile}'`);
  }

  const isExtended = manifest.profile === 'extended';
  const expectedLogicalCount = isExtended ? 31 : 30;
  const expectedExecutionCount = isExtended ? 62 : 60;
  const expectedCasesList = isExtended ? EXTENDED_LOGICAL_CASES : BASE_LOGICAL_CASES;

  if (manifest.logical_case_count !== expectedLogicalCount) {
    throw new Error(`logical_case_count mismatch: declared ${manifest.logical_case_count}, expected ${expectedLogicalCount}`);
  }

  if (!Array.isArray(manifest.executions)) {
    throw new Error('manifest.executions must be an array');
  }

  if (manifest.execution_count !== expectedExecutionCount) {
    throw new Error(`execution_count mismatch: declared ${manifest.execution_count}, expected ${expectedExecutionCount}`);
  }

  if (manifest.executions.length !== expectedExecutionCount) {
    throw new Error(`executions array length mismatch: contains ${manifest.executions.length} items, expected ${expectedExecutionCount}`);
  }

  const seenExecutionIds = new Set();
  const casesMap = new Map();

  for (let i = 0; i < manifest.executions.length; i++) {
    const rec = manifest.executions[i];
    const prefix = `Execution [${i}] (${rec ? rec.execution_id : 'undefined'})`;

    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      throw new Error(`${prefix}: record must be a non-null object`);
    }

    const stringFields = ['execution_id', 'case_id', 'version', 'endpoint', 'identity', 'expected_status_result', 'expected_bola_result', 'expected_drift'];
    for (const f of stringFields) {
      if (typeof rec[f] !== 'string' || rec[f].trim() === '') {
        throw new Error(`${prefix}: field '${f}' must be a non-empty string`);
      }
    }

    if (seenExecutionIds.has(rec.execution_id)) {
      throw new Error(`${prefix}: duplicate execution_id '${rec.execution_id}'`);
    }
    seenExecutionIds.add(rec.execution_id);

    if (rec.version !== 'v1' && rec.version !== 'v2') {
      throw new Error(`${prefix}: invalid version '${rec.version}'. Must be 'v1' or 'v2'`);
    }

    if (rec.execution_id !== `${rec.case_id}_${rec.version}`) {
      throw new Error(`${prefix}: execution_id '${rec.execution_id}' must match '<case_id>_<version>' (${rec.case_id}_${rec.version})`);
    }

    if (!casesMap.has(rec.case_id)) {
      casesMap.set(rec.case_id, new Set());
    }
    casesMap.get(rec.case_id).add(rec.version);

    if (!Number.isInteger(rec.expected_http_status) || rec.expected_http_status < 100 || rec.expected_http_status > 599) {
      throw new Error(`${prefix}: expected_http_status must be a valid HTTP status integer between 100 and 599`);
    }

    if (rec.actual_seeded_status !== undefined) {
      if (!Number.isInteger(rec.actual_seeded_status) || rec.actual_seeded_status < 100 || rec.actual_seeded_status > 599) {
        throw new Error(`${prefix}: actual_seeded_status must be an integer between 100 and 599`);
      }
    }

    if (!VALID_STATUS_RESULTS.has(rec.expected_status_result)) {
      throw new Error(`${prefix}: invalid expected_status_result '${rec.expected_status_result}'`);
    }
    if (!VALID_BOLA_RESULTS.has(rec.expected_bola_result)) {
      throw new Error(`${prefix}: invalid expected_bola_result '${rec.expected_bola_result}'`);
    }
    if (!VALID_DRIFT_VALUES.has(rec.expected_drift)) {
      throw new Error(`${prefix}: invalid expected_drift '${rec.expected_drift}'`);
    }

    // Status assertion consistency checks
    if (rec.actual_seeded_status !== undefined && rec.actual_seeded_status !== rec.expected_http_status) {
      if (rec.expected_status_result === 'STATUS_MATCH') {
        throw new Error(`${prefix}: expected_status_result cannot be 'STATUS_MATCH' when actual_seeded_status (${rec.actual_seeded_status}) != expected_http_status (${rec.expected_http_status})`);
      }
    }

    // Specific Case Status & BOLA Invariants
    if (rec.case_id === 'F01') {
      if (rec.expected_http_status !== 403 || rec.actual_seeded_status !== 200) {
        throw new Error(`${prefix}: F01 must declare expected_http_status=403 and actual_seeded_status=200`);
      }
      if (rec.expected_status_result !== 'BFLA_VIOLATION') {
        throw new Error(`${prefix}: F01 must declare expected_status_result='BFLA_VIOLATION'`);
      }
      if (rec.expected_bola_result !== 'NOT_APPLICABLE') {
        throw new Error(`${prefix}: F01 expected_bola_result must be 'NOT_APPLICABLE'`);
      }
    }
    if (rec.case_id === 'O01' || rec.case_id === 'O02') {
      if (rec.expected_http_status !== 403 || rec.actual_seeded_status !== 200) {
        throw new Error(`${prefix}: ${rec.case_id} must declare expected_http_status=403 and actual_seeded_status=200`);
      }
      if (rec.expected_status_result !== 'STATUS_ASSERTION_FAILED') {
        throw new Error(`${prefix}: ${rec.case_id} must declare expected_status_result='STATUS_ASSERTION_FAILED'`);
      }
      if (rec.expected_bola_result !== 'BOLA_VIOLATION') {
        throw new Error(`${prefix}: ${rec.case_id} must declare expected_bola_result='BOLA_VIOLATION'`);
      }
    }

    // BOPLA properties validation
    if (!Array.isArray(rec.bopla_properties)) {
      throw new Error(`${prefix}: bopla_properties must be an array`);
    }

    // Eligibility check: BOPLA findings must only exist if actual received status is 2xx.
    // If actual_seeded_status is declared, it represents the actual received response status.
    // Otherwise, expected_http_status is the baseline.
    const actualReceivedStatus = rec.actual_seeded_status !== undefined ? rec.actual_seeded_status : rec.expected_http_status;
    const isActual2xx = actualReceivedStatus >= 200 && actualReceivedStatus < 300;
    if (!isActual2xx && rec.bopla_properties.length > 0) {
      throw new Error(`${prefix}: Non-eligible response (actual received status=${actualReceivedStatus}) must not declare bopla_properties`);
    }

    let hasUnreviewedPresent = false;

    for (let j = 0; j < rec.bopla_properties.length; j++) {
      const prop = rec.bopla_properties[j];
      const propPrefix = `${prefix} bopla_properties[${j}]`;

      if (!prop || typeof prop !== 'object' || Array.isArray(prop)) {
        throw new Error(`${propPrefix}: property entry must be a non-null object`);
      }
      if (typeof prop.property_path !== 'string' || prop.property_path.trim() === '') {
        throw new Error(`${propPrefix}: property_path must be a non-empty string`);
      }
      if (!VALID_POLICY_STATES.has(prop.policy_state)) {
        throw new Error(`${propPrefix}: invalid policy_state '${prop.policy_state}'. Must be one of: EXPLICITLY_DENIED, ALLOWED, UNREVIEWED`);
      }
      if (!VALID_PRESENCE.has(prop.expected_presence)) {
        throw new Error(`${propPrefix}: invalid expected_presence '${prop.expected_presence}'`);
      }
      if (!VALID_BOPLA_DECISIONS.has(prop.expected_decision)) {
        throw new Error(`${propPrefix}: invalid expected_decision '${prop.expected_decision}'`);
      }

      // Exact 6-way decision consistency:
      if (prop.policy_state === 'EXPLICITLY_DENIED') {
        if (prop.expected_presence === 'PRESENT' && prop.expected_decision !== 'ALERT_BREACH') {
          throw new Error(`${propPrefix}: policy_state='EXPLICITLY_DENIED' and presence='PRESENT' requires expected_decision='ALERT_BREACH', got '${prop.expected_decision}'`);
        }
        if (prop.expected_presence === 'ABSENT' && prop.expected_decision !== 'PASS_ABSENT') {
          throw new Error(`${propPrefix}: policy_state='EXPLICITLY_DENIED' and presence='ABSENT' requires expected_decision='PASS_ABSENT', got '${prop.expected_decision}'`);
        }
      } else if (prop.policy_state === 'ALLOWED') {
        if (prop.expected_presence === 'PRESENT' && prop.expected_decision !== 'PASS_ALLOWED') {
          throw new Error(`${propPrefix}: policy_state='ALLOWED' and presence='PRESENT' requires expected_decision='PASS_ALLOWED', got '${prop.expected_decision}'`);
        }
        if (prop.expected_presence === 'ABSENT' && prop.expected_decision !== 'PASS_ALLOWED_ABSENT') {
          throw new Error(`${propPrefix}: policy_state='ALLOWED' and presence='ABSENT' requires expected_decision='PASS_ALLOWED_ABSENT', got '${prop.expected_decision}'`);
        }
      } else if (prop.policy_state === 'UNREVIEWED') {
        if (prop.expected_presence === 'PRESENT') {
          if (prop.expected_decision !== 'ALERT_DRIFT') {
            throw new Error(`${propPrefix}: policy_state='UNREVIEWED' and presence='PRESENT' requires expected_decision='ALERT_DRIFT', got '${prop.expected_decision}'`);
          }
          hasUnreviewedPresent = true;
        }
        if (prop.expected_presence === 'ABSENT' && prop.expected_decision !== 'NO_DRIFT_ABSENT') {
          throw new Error(`${propPrefix}: policy_state='UNREVIEWED' and presence='ABSENT' requires expected_decision='NO_DRIFT_ABSENT', got '${prop.expected_decision}'`);
        }
      }
    }

    // Drift Consistency Check
    if (hasUnreviewedPresent) {
      if (rec.expected_drift !== 'ALERT_DRIFT') {
        throw new Error(`${prefix}: contains UNREVIEWED + PRESENT property but declares expected_drift='${rec.expected_drift}', expected 'ALERT_DRIFT'`);
      }
    } else {
      if (rec.expected_drift !== 'NO_DRIFT') {
        throw new Error(`${prefix}: contains no UNREVIEWED + PRESENT properties but declares expected_drift='${rec.expected_drift}', expected 'NO_DRIFT'`);
      }
    }
  }

  // Case coverage verification
  for (const expectedCase of expectedCasesList) {
    if (!casesMap.has(expectedCase)) {
      throw new Error(`Missing expected logical case '${expectedCase}' in manifest`);
    }
    const versions = casesMap.get(expectedCase);
    if (!versions.has('v1') || !versions.has('v2') || versions.size !== 2) {
      throw new Error(`Logical case '${expectedCase}' must contain exactly one 'v1' and one 'v2' execution`);
    }
  }

  if (casesMap.size !== expectedLogicalCount) {
    throw new Error(`Logical case count mismatch: found ${casesMap.size} distinct cases, expected ${expectedLogicalCount}`);
  }

  return true;
}

module.exports = { validateManifest };
