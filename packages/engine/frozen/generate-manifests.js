// generate-manifests.js
const fs = require('fs');
const path = require('path');

const baseDir = path.join(__dirname);

function buildExecutions() {
  const records = [];

  const addCase = (case_id, category, endpoint, identity, v1_spec, v2_spec) => {
    // v1 execution
    records.push({
      execution_id: `${case_id}_v1`,
      case_id,
      version: 'v1',
      endpoint,
      identity,
      expected_http_status: v1_spec.expected_http_status,
      ...(v1_spec.actual_seeded_status !== undefined ? { actual_seeded_status: v1_spec.actual_seeded_status } : {}),
      expected_status_result: v1_spec.expected_status_result,
      expected_bola_result: v1_spec.expected_bola_result,
      bopla_properties: v1_spec.bopla_properties,
      expected_drift: v1_spec.expected_drift
    });

    // v2 execution
    records.push({
      execution_id: `${case_id}_v2`,
      case_id,
      version: 'v2',
      endpoint,
      identity,
      expected_http_status: v2_spec.expected_http_status,
      ...(v2_spec.actual_seeded_status !== undefined ? { actual_seeded_status: v2_spec.actual_seeded_status } : {}),
      expected_status_result: v2_spec.expected_status_result,
      expected_bola_result: v2_spec.expected_bola_result,
      bopla_properties: v2_spec.bopla_properties,
      expected_drift: v2_spec.expected_drift
    });
  };

  // Helper for symmetrical P-cases (seeded leaks in both v1 and v2)
  const addSymmetricalBoplaLeak = (case_id, endpoint, identity, property_path, bola_res = 'BOLA_OWNERSHIP_CONFIRMED') => {
    const spec = {
      expected_http_status: 200,
      expected_status_result: 'STATUS_MATCH',
      expected_bola_result: bola_res,
      bopla_properties: [
        {
          property_path,
          policy_state: 'EXPLICITLY_DENIED',
          expected_presence: 'PRESENT',
          expected_decision: 'ALERT_BREACH'
        }
      ],
      expected_drift: 'NO_DRIFT'
    };
    addCase(case_id, 'BOPLA', endpoint, identity, spec, spec);
  };

  // Helper for symmetrical Controls (allowed in both v1 and v2)
  const addSymmetricalBoplaControl = (case_id, endpoint, identity, property_path, bola_res = 'BOLA_OWNERSHIP_CONFIRMED') => {
    const spec = {
      expected_http_status: 200,
      expected_status_result: 'STATUS_MATCH',
      expected_bola_result: bola_res,
      bopla_properties: [
        {
          property_path,
          policy_state: 'ALLOWED',
          expected_presence: 'PRESENT',
          expected_decision: 'PASS_ALLOWED'
        }
      ],
      expected_drift: 'NO_DRIFT'
    };
    addCase(case_id, 'BOPLA_CONTROL', endpoint, identity, spec, spec);
  };

  // Helper for symmetrical Negative Guards (denied property absent in both v1 and v2)
  const addSymmetricalBoplaGuard = (case_id, endpoint, identity, property_path, bola_res = 'BOLA_OWNERSHIP_CONFIRMED') => {
    const spec = {
      expected_http_status: 200,
      expected_status_result: 'STATUS_MATCH',
      expected_bola_result: bola_res,
      bopla_properties: [
        {
          property_path,
          policy_state: 'EXPLICITLY_DENIED',
          expected_presence: 'ABSENT',
          expected_decision: 'PASS_ABSENT'
        }
      ],
      expected_drift: 'NO_DRIFT'
    };
    addCase(case_id, 'BOPLA_GUARD', endpoint, identity, spec, spec);
  };

  // 1-8. P01-P08: Seeded property leaks
  addSymmetricalBoplaLeak('P01', '/api/students/101', 's101', 'admin_notes');
  addSymmetricalBoplaLeak('P02', '/api/students/101', 's101', 'profile.internal_remarks');
  addSymmetricalBoplaLeak('P03', '/api/students', 's101', 'items[].disciplinary_record', 'NOT_APPLICABLE');
  addSymmetricalBoplaLeak('P04', '/api/students/101/marks', 'faculty_a', 'admin_review_status');
  addSymmetricalBoplaLeak('P05', '/api/faculty/classes/201', 'faculty_a', 'faculty.salary_band');
  addSymmetricalBoplaLeak('P06', '/api/students', 'faculty_a', 'items[].private_contact_number', 'NOT_APPLICABLE');
  addSymmetricalBoplaLeak('P07', '/api/students/101', 's101', 'audit.internal_case_id');
  addSymmetricalBoplaLeak('P08', '/api/students/101/marks', 's101', 'admin_review_status');

  // 9. F01: BFLA defect (faculty accessing admin route, expected 403, actual 200)
  const f01Spec = {
    expected_http_status: 403,
    actual_seeded_status: 200,
    expected_status_result: 'BFLA_VIOLATION',
    expected_bola_result: 'NOT_APPLICABLE',
    bopla_properties: [],
    expected_drift: 'NO_DRIFT'
  };
  addCase('F01', 'BFLA', '/api/admin/students/101', 'faculty_a', f01Spec, f01Spec);

  // 10. O01: BOLA defect (student 101 accessing student 102, expected 403, actual 200)
  const o01Spec = {
    expected_http_status: 403,
    actual_seeded_status: 200,
    expected_status_result: 'STATUS_ASSERTION_FAILED',
    expected_bola_result: 'BOLA_VIOLATION',
    bopla_properties: [],
    expected_drift: 'NO_DRIFT'
  };
  addCase('O01', 'BOLA', '/api/students/102', 's101', o01Spec, o01Spec);

  // 11. O02: BOLA defect (faculty A accessing class 202, expected 403, actual 200)
  const o02Spec = {
    expected_http_status: 403,
    actual_seeded_status: 200,
    expected_status_result: 'STATUS_ASSERTION_FAILED',
    expected_bola_result: 'BOLA_VIOLATION',
    bopla_properties: [],
    expected_drift: 'NO_DRIFT'
  };
  addCase('O02', 'BOLA', '/api/faculty/classes/202', 'faculty_a', o02Spec, o02Spec);

  // 12. R01: Regression for risk_flag (explicitly denied for student; v1 absent, v2 present)
  addCase(
    'R01', 'BOPLA', '/api/students/101', 's101',
    {
      expected_http_status: 200,
      expected_status_result: 'STATUS_MATCH',
      expected_bola_result: 'BOLA_OWNERSHIP_CONFIRMED',
      bopla_properties: [{
        property_path: 'risk_flag',
        policy_state: 'EXPLICITLY_DENIED',
        expected_presence: 'ABSENT',
        expected_decision: 'PASS_ABSENT'
      }],
      expected_drift: 'NO_DRIFT'
    },
    {
      expected_http_status: 200,
      expected_status_result: 'STATUS_MATCH',
      expected_bola_result: 'BOLA_OWNERSHIP_CONFIRMED',
      bopla_properties: [{
        property_path: 'risk_flag',
        policy_state: 'EXPLICITLY_DENIED',
        expected_presence: 'PRESENT',
        expected_decision: 'ALERT_BREACH'
      }],
      expected_drift: 'NO_DRIFT'
    }
  );

  // 13. R02: Regression for grade_explanation (unreviewed; v1 absent, v2 present)
  addCase(
    'R02', 'DRIFT', '/api/students/101/marks', 's101',
    {
      expected_http_status: 200,
      expected_status_result: 'STATUS_MATCH',
      expected_bola_result: 'BOLA_OWNERSHIP_CONFIRMED',
      bopla_properties: [{
        property_path: 'grade_explanation',
        policy_state: 'UNREVIEWED',
        expected_presence: 'ABSENT',
        expected_decision: 'NO_DRIFT_ABSENT'
      }],
      expected_drift: 'NO_DRIFT'
    },
    {
      expected_http_status: 200,
      expected_status_result: 'STATUS_MATCH',
      expected_bola_result: 'BOLA_OWNERSHIP_CONFIRMED',
      bopla_properties: [{
        property_path: 'grade_explanation',
        policy_state: 'UNREVIEWED',
        expected_presence: 'PRESENT',
        expected_decision: 'ALERT_DRIFT'
      }],
      expected_drift: 'ALERT_DRIFT'
    }
  );

  // 14-20. Controls C01-C07
  addSymmetricalBoplaControl('C01', '/api/students/101', 's101', 'profile.display_name');
  addSymmetricalBoplaControl('C02', '/api/students/101/marks', 's101', 'marks[].course');
  addSymmetricalBoplaControl('C03', '/api/students/101', 'faculty_a', 'faculty_remarks');
  addSymmetricalBoplaControl('C04', '/api/students/101', 'admin1', 'admin_notes');
  addSymmetricalBoplaControl('C05', '/api/students', 's101', 'items[].name', 'NOT_APPLICABLE');
  addSymmetricalBoplaControl('C06', '/api/faculty/classes/201', 'faculty_a', 'roster[].internal_remarks');
  addSymmetricalBoplaControl('C07', '/api/admin/students/101', 'admin1', 'private_contact_number', 'NOT_APPLICABLE');

  // 21-22. Object Controls OC1, OC2
  const oc1Spec = {
    expected_http_status: 200,
    expected_status_result: 'STATUS_MATCH',
    expected_bola_result: 'BOLA_OWNERSHIP_CONFIRMED',
    bopla_properties: [],
    expected_drift: 'NO_DRIFT'
  };
  addCase('OC1', 'BOLA_CONTROL', '/api/students/101', 's101', oc1Spec, oc1Spec);
  addCase('OC2', 'BOLA_CONTROL', '/api/faculty/classes/201', 'faculty_a', oc1Spec, oc1Spec);

  // 23-24. BFLA Guards G01, G02
  const g01Spec = {
    expected_http_status: 403,
    expected_status_result: 'BFLA_DENIAL_CONFIRMED',
    expected_bola_result: 'NOT_APPLICABLE',
    bopla_properties: [],
    expected_drift: 'NO_DRIFT'
  };
  addCase('G01', 'BFLA_GUARD', '/api/admin/students/101', 's101', g01Spec, g01Spec);
  addCase('G02', 'BFLA_GUARD', '/api/faculty/classes/201', 's101', g01Spec, g01Spec);

  // 25-26. BOLA Guards G03, G04
  const g03Spec = {
    expected_http_status: 403,
    expected_status_result: 'STATUS_MATCH',
    expected_bola_result: 'BOLA_DENIAL_CONFIRMED',
    bopla_properties: [],
    expected_drift: 'NO_DRIFT'
  };
  addCase('G03', 'BOLA_GUARD', '/api/students/102/marks', 's101', g03Spec, g03Spec);
  addCase('G04', 'BOLA_GUARD', '/api/students/101', 'faculty_b', g03Spec, g03Spec);

  // 27-30. BOPLA Guards G05, G06, G07, G08
  addSymmetricalBoplaGuard('G05', '/api/students/101', 'faculty_a', 'admin_notes');
  addSymmetricalBoplaGuard('G06', '/api/students', 'faculty_a', 'items[].disciplinary_record', 'NOT_APPLICABLE');
  addSymmetricalBoplaGuard('G07', '/api/students', 's101', 'items[].private_contact_number', 'NOT_APPLICABLE');
  addSymmetricalBoplaGuard('G08', '/api/students/101', 's101', 'faculty_remarks');

  return records;
}

const baseExecutions = buildExecutions();
const baseManifest = {
  profile: 'base',
  logical_case_count: 30,
  execution_count: baseExecutions.length,
  executions: baseExecutions
};

// Extended executions: exact copy of base + C08_v1 and C08_v2
const extExecutions = [...baseExecutions];
extExecutions.push({
  execution_id: 'C08_v1',
  case_id: 'C08',
  version: 'v1',
  endpoint: '/api/students/101',
  identity: 'faculty_a',
  expected_http_status: 200,
  expected_status_result: 'STATUS_MATCH',
  expected_bola_result: 'BOLA_OWNERSHIP_CONFIRMED',
  bopla_properties: [
    {
      property_path: 'risk_flag',
      policy_state: 'ALLOWED',
      expected_presence: 'ABSENT',
      expected_decision: 'PASS_ALLOWED_ABSENT'
    }
  ],
  expected_drift: 'NO_DRIFT'
});
extExecutions.push({
  execution_id: 'C08_v2',
  case_id: 'C08',
  version: 'v2',
  endpoint: '/api/students/101',
  identity: 'faculty_a',
  expected_http_status: 200,
  expected_status_result: 'STATUS_MATCH',
  expected_bola_result: 'BOLA_OWNERSHIP_CONFIRMED',
  bopla_properties: [
    {
      property_path: 'risk_flag',
      policy_state: 'ALLOWED',
      expected_presence: 'PRESENT',
      expected_decision: 'PASS_ALLOWED'
    }
  ],
  expected_drift: 'NO_DRIFT'
});

const extManifest = {
  profile: 'extended',
  logical_case_count: 31,
  execution_count: extExecutions.length,
  executions: extExecutions
};

fs.writeFileSync(path.join(baseDir, 'manifest.base.json'), JSON.stringify(baseManifest, null, 2), 'utf-8');
fs.writeFileSync(path.join(baseDir, 'manifest.extended.json'), JSON.stringify(extManifest, null, 2), 'utf-8');
console.log(`Generated manifest.base.json (${baseManifest.execution_count} executions, ${baseManifest.logical_case_count} cases)`);
console.log(`Generated manifest.extended.json (${extManifest.execution_count} executions, ${extManifest.logical_case_count} cases)`);
