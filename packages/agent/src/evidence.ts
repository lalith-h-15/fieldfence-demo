// Minimal, redacted evidence. By default NO value (and no body) ever leaves the agent.
//   * value_types / max_value_length / occurrences describe the value without revealing it
//   * fingerprint is an HMAC-SHA256 under a secret key: not recoverable, not brute-forceable without the key
//   * preview is null unless the operator opts in, and then it is masked (first 2 chars of a string only)
import { randomBytes } from 'node:crypto';
import type { Fingerprint, FindingEvidence } from '@fieldfence/contract';
import type { LeafKind, PropertyDecision } from '@fieldfence/engine';
import { canonicalJson, hmacHex, sha256Hex } from './canonical';

import { ConfigError } from './config';

export interface EvidenceKey { key: Uint8Array; keyId: string; ephemeral: boolean; preview: boolean }

export function resolveEvidenceKey(env: NodeJS.ProcessEnv, name: string, preview: boolean): EvidenceKey {
  const v = env[name];
  if (v) {
    if (v.length < 32) throw new ConfigError(`${name} must be at least 32 characters`);
    const key = new TextEncoder().encode(v);
    return { key, keyId: sha256Hex(key).slice(0, 8), ephemeral: false, preview };
  }
  const key = randomBytes(32);
  return { key, keyId: 'ephemeral-' + sha256Hex(key).slice(0, 8), ephemeral: true, preview };
}

export const fingerprint = (k: EvidenceKey, data: string | Uint8Array): Fingerprint => ({
  algorithm: 'HMAC-SHA256', key_id: k.keyId, digest: hmacHex(k.key, data),
});

/**
 * All values found at a property path in the engine's path notation:
 *   "a.b" nested keys, "items[].x" every element of items, "tags" a bare primitive-array key (the array itself),
 *   "items[]" the elements of items (used for empty-object elements).
 */
export function valuesAtPath(body: unknown, path: string): unknown[] {
  let cur: unknown[] = [body];
  for (const seg of path.split('.')) {
    const isArr = seg.endsWith('[]');
    const key = isArr ? seg.slice(0, -2) : seg;
    const next: unknown[] = [];
    for (const node of cur) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
      const v = (node as Record<string, unknown>)[key];
      if (v === undefined) continue;
      if (isArr) { if (Array.isArray(v)) next.push(...v); } else next.push(v);
    }
    cur = next;
  }
  return cur;
}

type VT = FindingEvidence['value_types'][number];
const typeOf = (v: unknown): VT => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : (typeof v as VT));
const lengthOf = (v: unknown): number => (typeof v === 'string' ? v.length : JSON.stringify(v)?.length ?? 0);

function mask(values: unknown[]): string | null {
  const first = values[0];
  if (typeof first !== 'string') return null;
  return (first.slice(0, 2) + '…').slice(0, 10) + ` (len ${first.length})`;
}

export function leafEvidence(body: unknown, d: PropertyDecision, k: EvidenceKey): FindingEvidence {
  const values = valuesAtPath(body, d.property_path);
  return {
    evidence_kind: 'LEAF',
    property_path: d.property_path,
    policy_state: d.policy_state,
    decision: d.decision as 'ALERT_BREACH' | 'ALERT_DRIFT',
    leaf_kinds: d.leaf_kinds as LeafKind[],
    occurrences: values.length,
    value_types: [...new Set(values.map(typeOf))].sort() as VT[],
    max_value_length: values.reduce<number>((m, v) => Math.max(m, lengthOf(v)), 0),
    fingerprint: fingerprint(k, canonicalJson(values)),
    preview: k.preview ? mask(values) : null,
  };
}

export function containerEvidence(containerPath: string, policyState: 'UNREVIEWED', k: EvidenceKey): FindingEvidence {
  return {
    evidence_kind: 'EMPTY_ARRAY_CONTAINER', property_path: containerPath, policy_state: policyState, decision: 'ALERT_DRIFT',
    leaf_kinds: [], occurrences: 0, value_types: ['array'], max_value_length: 2,
    fingerprint: fingerprint(k, canonicalJson([])), preview: null,
  };
}
