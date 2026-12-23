// Applying reviewers' decisions to the agent's policy. Pure data transformation: the frozen engine still makes every decision.
//   allow -> property added to the role's allow-list (and removed from deny if it was there)
//   deny  -> property added to the role's deny-list  (and removed from allow if it was there)
// Overrides come from the backend (--apply-reviews) or from an exported file (--policy-overrides, "policy as code" in a repo).
import { readFileSync } from 'node:fs';
import { PolicyOverridesSchema, POLICY_OVERRIDES_PATH } from '@fieldfence/contract';
import type { PolicyOverrides } from '@fieldfence/contract';
import type { RolePolicy } from '@fieldfence/engine';
import { ConfigError } from './config';

export function applyOverrides(policies: Record<string, RolePolicy>, o: PolicyOverrides): { policies: Record<string, RolePolicy>; applied: number; unknownKeys: string[] } {
  const out: Record<string, RolePolicy> = JSON.parse(JSON.stringify(policies));
  let applied = 0; const unknownKeys: string[] = [];
  for (const [key, rule] of Object.entries(o.rules)) {
    // A review can only refine a role/endpoint that already has a policy; it can never create access for an unconfigured one.
    const base = out[key];
    if (!base) { unknownKeys.push(key); continue; }
    const allow = new Set(base.allow ?? []); const deny = new Set(base.deny ?? []);
    for (const p of rule.allow) { allow.add(p); deny.delete(p); applied++; }
    for (const p of rule.deny) { deny.add(p); allow.delete(p); applied++; }
    out[key] = { ...base, allow: [...allow].sort(), deny: [...deny].sort() };
  }
  return { policies: out, applied, unknownKeys };
}

export function readOverridesFile(file: string): PolicyOverrides {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf-8')); } catch (e) { throw new ConfigError(`cannot read policy overrides ${file}: ${(e as NodeJS.ErrnoException).code ?? 'invalid JSON'}`); }
  const r = PolicyOverridesSchema.safeParse(raw);
  if (!r.success) throw new ConfigError('invalid policy overrides file: ' + (r.error.issues[0]?.message ?? 'schema mismatch'));
  return r.data;
}

/** Fails CLOSED: if reviews were requested and cannot be fetched, the run must not silently use a stale policy. */
export async function fetchOverrides(backendUrl: string, token: string, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<PolicyOverrides> {
  let res: Response;
  try {
    res = await fetchImpl(new URL(POLICY_OVERRIDES_PATH, backendUrl), { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  } catch { throw new ReviewSyncError('could not reach the backend to fetch review decisions'); }
  if (res.status !== 200) throw new ReviewSyncError(`backend refused to provide review decisions (HTTP ${res.status})`);
  const parsed = PolicyOverridesSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new ReviewSyncError('backend returned malformed review decisions');
  return parsed.data;
}

export class ReviewSyncError extends Error {}
