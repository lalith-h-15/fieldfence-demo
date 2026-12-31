// `fieldfence-agent init`: observe the API as each role and DRAFT a config + policy for a human to review.
//
// Observation is not authorization. The draft therefore errs towards making a human look:
//   * a field every observed role receives            -> allow  (it is common to all roles)
//   * a field only SOME roles receive                 -> NOT allowed for them: it appears as "unreviewed drift" in the first run
//                                                        and lands in the dashboard's Review queue (Allow / Block / Waive)
//   * a field some roles receive and this role doesn't-> deny for this role (so a later appearance is a confirmed breach)
//   * a path observed as only ONE role                -> everything is drafted as allow with a loud warning (nothing to compare against)
// No LLM, and field names NEVER change a decision: allow/deny come only from set arithmetic over what the API returned.
// The one use of names is a FLAG-ONLY warning (`sensitive_allowed`): a drafted-allowed field whose name looks like a credential or identifier, so a human looks at it.
import { extractPropertyPaths } from '@fieldfence/engine';
import { sensitiveReason } from '@fieldfence/contract';
import { ConfigError } from './config';
import { executeGet } from './http';

export interface InitOptions {
  baseUrl: string;
  identities: { name: string; tokenEnv: string; token: string }[];
  paths: string[];
  timeoutMs: number;
  maxBodyBytes: number;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export interface InitResult {
  config: Record<string, unknown>;
  policy: { revision: string; note: string; rules: Record<string, { allow: string[]; deny: string[] }>; _draft: DraftMeta };
  warnings: string[];
}
interface DraftMeta { generated_at: string; status: 'DRAFT - NOT REVIEWED'; observed: Record<string, number>; needs_review: Record<string, string[]>; sensitive_allowed: Record<string, { path: string; word: string }[]>; skipped: { identity: string; path: string; reason: string }[] }

const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'root';

export async function draftPolicy(o: InitOptions): Promise<InitResult> {
  const warnings: string[] = []; const skipped: DraftMeta['skipped'] = [];
  const observed: Record<string, Set<string>> = {}; // policy_key -> property paths
  const byPath = new Map<string, string[]>();       // path -> policy keys that were observable

  for (const path of o.paths) {
    for (const id of o.identities) {
      const out = await executeGet({ baseUrl: o.baseUrl, path, token: id.token, timeoutMs: o.timeoutMs, maxBodyBytes: o.maxBodyBytes, fetchImpl: o.fetchImpl });
      const key = `${id.name}|${path}`;
      if (out.kind === 'error') { skipped.push({ identity: id.name, path, reason: out.code }); continue; }
      if (out.status < 200 || out.status >= 300) { skipped.push({ identity: id.name, path, reason: `HTTP ${out.status} (not a 2xx; role is denied or the path is wrong)` }); continue; }
      if (!/^application\/(.*\+)?json(;.*)?$/i.test(out.contentType ?? '')) { skipped.push({ identity: id.name, path, reason: 'not a JSON response' }); continue; }
      try {
        const paths = extractPropertyPaths(JSON.parse(new TextDecoder().decode(out.bytes))).paths;
        observed[key] = new Set(paths); byPath.set(path, [...(byPath.get(path) ?? []), key]);
      } catch { skipped.push({ identity: id.name, path, reason: 'unsupported or invalid JSON structure' }); }
    }
  }

  const rules: InitResult['policy']['rules'] = {}; const needsReview: Record<string, string[]> = {}; const sensitive: DraftMeta['sensitive_allowed'] = {}; const counts: Record<string, number> = {};
  for (const [path, keys] of byPath) {
    const union = new Set<string>(); for (const k of keys) for (const p of observed[k]!) union.add(p);
    if (keys.length === 1) warnings.push(`${path}: only one role could read it, so there is nothing to compare; every observed field was drafted as ALLOWED. Add a second identity (ideally a lower-privileged one) and re-run init.`);
    for (const k of keys) {
      const mine = observed[k]!;
      const common = [...mine].filter((p) => keys.every((o2) => observed[o2]!.has(p)));
      const partial = [...mine].filter((p) => !common.includes(p));
      const allow = keys.length === 1 ? [...mine] : common;
      const deny = [...union].filter((p) => !mine.has(p));
      rules[k] = { allow: allow.sort(), deny: deny.sort() };
      counts[k] = mine.size;
      const flagged = rules[k]!.allow.flatMap((p) => { const w = sensitiveReason(p); return w ? [{ path: p, word: w }] : []; });
      if (flagged.length) sensitive[k] = flagged;
      if (keys.length > 1 && partial.length) needsReview[k] = partial.sort();
    }
  }
  if (!byPath.size) throw new ConfigError('init could not read any path as any identity; nothing to draft (check the base URL, tokens and paths)');
  const sensitiveKeys = Object.keys(sensitive);
  if (sensitiveKeys.length) warnings.push(`${new Set(sensitiveKeys.flatMap((k) => sensitive[k]!.map((f) => f.path))).size} drafted-ALLOWED field(s) have credential- or identifier-looking names (see _draft.sensitive_allowed). Names only prompt a look: they changed nothing in the draft. Check that every role should really receive them.`);
  if (skipped.length) warnings.push(`${skipped.length} identity/path combination(s) were skipped (see _draft.skipped in the policy file).`);

  const endpoints = [...byPath].flatMap(([, keys]) => keys.map((k) => {
    const [identity, path] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)];
    return { id: `${identity}-${slug(path)}`, identity, path, expected_status: 200, object_access: 'NOT_APPLICABLE' };
  }));
  const ids = new Set<string>();
  for (const e of endpoints) { let n = e.id, i = 2; while (ids.has(n)) n = `${e.id}-${i++}`; e.id = n; ids.add(n); }

  return {
    config: {
      target: { base_url: o.baseUrl, timeout_ms: o.timeoutMs, max_body_bytes: o.maxBodyBytes },
      identities: Object.fromEntries(o.identities.map((i) => [i.name, { token_env: i.tokenEnv }])),
      policy_file: 'policy.json',
      endpoints,
    },
    policy: {
      revision: 'draft',
      note: 'DRAFT generated by fieldfence-agent init from live responses. Observation is not authorization: review every rule, then commit it. Fields listed in _draft.needs_review are visible to only some roles and are deliberately NOT allowed yet; the first run reports them as drift so they reach the Review queue.',
      rules,
      _draft: { generated_at: (o.now ?? new Date()).toISOString(), status: 'DRAFT - NOT REVIEWED', observed: counts, needs_review: needsReview, sensitive_allowed: sensitive, skipped },
    },
    warnings,
  };
}
