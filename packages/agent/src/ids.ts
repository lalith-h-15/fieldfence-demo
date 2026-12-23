// Reproducible identifiers. Same inputs -> same ids; nothing here reads the clock or a random source.
//
//   execution_key = H(endpoint id, identity, method, path, policy key, engine revision)   what is being checked
//   run_id        = H(config fingerprint, run label)                                       one run of the whole config
//   execution_id  = H(run_id, execution_key)                                               one check inside one run
//
// Re-running with the same --run-label and the same config reproduces every id exactly, which is what
// lets the backend (Milestone 4) treat a re-submitted run as a duplicate instead of a new run.
import { ENGINE_REVISION } from '@fieldfence/contract';
import { canonicalJson, sha256Hex } from './canonical';

export interface KeyInput { endpoint_id: string; identity: string; path: string; policy_key: string | null }

export const executionKey = (k: KeyInput): string =>
  'ek_' + sha256Hex(canonicalJson({ ...k, method: 'GET', engine: ENGINE_REVISION })).slice(0, 16);

export const runId = (configFingerprint: string, runLabel: string): string =>
  'run_' + sha256Hex(canonicalJson({ configFingerprint, runLabel })).slice(0, 16);

export const executionId = (run: string, key: string): string =>
  'ex_' + sha256Hex(canonicalJson({ run, key })).slice(0, 24);

/** Default label when the operator gives none. It is stamped into the output so the run can be reproduced. */
export const defaultRunLabel = (now: Date): string => now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
