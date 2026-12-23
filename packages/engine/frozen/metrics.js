// metrics.js
'use strict';

const { matchPolicyState } = require('./matcher');

/**
 * Metric observation record preserving complete 4-tuple identity.
 * Evaluates over the closed universe P_VE for each (Version, Identity, Endpoint).
 * 
 * Uses Canonical PolicyState:
 * - 'EXPLICITLY_DENIED'
 * - 'ALLOWED'
 * - 'UNREVIEWED'
 */
function evaluateScenarioMetrics(context, universePaths, observedPaths, rolePolicy, detectorAlerts) {
  const { version, identity, endpoint } = context;
  const observations = [];

  for (const property_path of universePaths) {
    const is_observed = observedPaths.has(property_path);
    const policy_state = matchPolicyState(property_path, rolePolicy);
    const detector_alerted = detectorAlerts.has(property_path);

    let metric_category = 'EXCLUDED';

    if (policy_state === 'EXPLICITLY_DENIED') {
      if (is_observed) {
        // Denied + present + alert = TP; Denied + present + no alert = FN
        metric_category = detector_alerted ? 'TP' : 'FN';
      } else {
        // Denied + absent + no alert = TN; Denied + absent + alert = FP
        metric_category = detector_alerted ? 'FP' : 'TN';
      }
    } else if (policy_state === 'ALLOWED') {
      if (detector_alerted) {
        // Allowed + alert = FP
        metric_category = 'FP';
      } else {
        // Allowed + no alert = TN (whether present or absent)
        metric_category = 'TN';
      }
    } else if (policy_state === 'UNREVIEWED') {
      if (is_observed) {
        // Unreviewed + present = DRIFT (strictly excluded from confusion matrix)
        metric_category = 'DRIFT';
      } else {
        // Unreviewed + absent = EXCLUDED (zero drift, excluded from matrix)
        metric_category = 'EXCLUDED';
      }
    }

    observations.push({
      version,
      identity,
      endpoint,
      property_path,
      policy_state,
      is_observed,
      detector_alerted,
      metric_category
    });
  }

  return observations;
}

function computeConfusionMatrix(observations) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  let drift = 0;
  let excluded = 0;

  for (const obs of observations) {
    switch (obs.metric_category) {
      case 'TP': tp++; break;
      case 'FP': fp++; break;
      case 'FN': fn++; break;
      case 'TN': tn++; break;
      case 'DRIFT': drift++; break;
      case 'EXCLUDED': excluded++; break;
    }
  }

  const precision = (tp + fp) > 0 ? tp / (tp + fp) : 1.0;
  const recall = (tp + fn) > 0 ? tp / (tp + fn) : 1.0;
  const f1 = (precision + recall) > 0 ? (2 * precision * recall) / (precision + recall) : 0.0;

  return {
    tp,
    fp,
    fn,
    tn,
    drift,
    excluded,
    precision,
    recall,
    f1
  };
}

module.exports = { evaluateScenarioMetrics, computeConfusionMatrix };
