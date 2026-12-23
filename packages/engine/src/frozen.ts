// Typed bindings to the FROZEN Revision 2.3.5 JavaScript. Nothing here re-implements
// a rule: every security decision is delegated to the original file.
import type { PolicyState, RolePolicy, ActualResponse, ContainerResult } from './types';

/* eslint-disable @typescript-eslint/no-require-imports */
const matcher = require('../frozen/matcher.js') as {
  matchPolicyState(propertyPath: string, rolePolicy: RolePolicy | null | undefined): PolicyState;
};

const rules = require('../frozen/response-rules.js') as {
  classifyBflaResponse(
    actual: ActualResponse | null | undefined,
    expectedDenialStatuses?: number[],
  ): { statusResult: string; exitCode: number };
  isBoplaEligible(actual: unknown): boolean;
  evaluateArrayContainer(
    arrayKey: string,
    arrayValue: unknown,
    rolePolicy: RolePolicy,
    shapeManifest: Record<string, string>,
  ): ContainerResult;
};

const metrics = require('../frozen/metrics.js') as {
  evaluateScenarioMetrics(
    context: { version: string; identity: string; endpoint: string },
    universePaths: string[],
    observedPaths: Set<string>,
    rolePolicy: RolePolicy,
    detectorAlerts: Set<string>,
  ): MetricRow[];
  computeConfusionMatrix(rows: MetricRow[]): ConfusionMatrix;
};

const validator = require('../frozen/validator.js') as {
  validateManifest(manifest: unknown, expectedProfile?: 'base' | 'extended' | null): true;
};

export interface MetricRow {
  version: string;
  identity: string;
  endpoint: string;
  property_path: string;
  policy_state: PolicyState;
  is_observed: boolean;
  detector_alerted: boolean;
  metric_category: 'TP' | 'FP' | 'FN' | 'TN' | 'DRIFT' | 'EXCLUDED';
}

export interface ConfusionMatrix {
  tp: number; fp: number; fn: number; tn: number; drift: number; excluded: number;
  precision: number; recall: number; f1: number;
}

export const matchPolicyState = matcher.matchPolicyState;
export const classifyBflaResponse = rules.classifyBflaResponse;
export const isBoplaEligible = rules.isBoplaEligible;
export const evaluateArrayContainer = rules.evaluateArrayContainer;
export const evaluateScenarioMetrics = metrics.evaluateScenarioMetrics;
export const computeConfusionMatrix = metrics.computeConfusionMatrix;
export const validateManifest = validator.validateManifest;
