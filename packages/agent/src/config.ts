import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { applyOverrides } from './policy';
import type { RolePolicy } from '@fieldfence/engine';
import { canonicalJson, sha256Hex } from './canonical';

export class ConfigError extends Error {}

const identityName = z.string().regex(/^[A-Za-z0-9_-]{1,60}$/);
const envName = z.string().regex(/^[A-Z][A-Z0-9_]{1,80}$/);
const httpUrl = z.string().max(300).refine((s) => {
  try { const u = new URL(s); return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash; }
  catch { return false; }
}, 'must be an http(s) origin like http://host:port with no credentials, path, query or fragment');

/** Only a plain absolute path on the target: never an absolute URL, protocol-relative URL, or backslash trick. */
const targetPath = z.string().min(1).max(500).refine(
  (p) => p.startsWith('/') && !p.startsWith('//') && !/[\s\\#]/.test(p) && !p.includes('://'),
  'must be an absolute path starting with a single "/" (no scheme, host, whitespace, backslash or fragment)',
);

export const EndpointSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  identity: identityName,
  path: targetPath,
  expected_status: z.number().int().min(100).max(599).default(200),
  object_access: z.enum(['OWN', 'FOREIGN', 'NOT_APPLICABLE']).default('NOT_APPLICABLE'),
  denial_scope: z.enum(['FUNCTION', 'OBJECT']).default('OBJECT'),
  /** undefined = "<identity>|<path>"; null = BOPLA deliberately not configured for this endpoint. */
  policy_key: z.string().max(400).nullable().optional(),
  external_ref: z.string().max(100).optional(),
}).strict();

export const ConfigSchema = z.object({
  target: z.object({
    base_url: httpUrl,
    timeout_ms: z.number().int().min(100).max(60_000).default(5000),
    max_body_bytes: z.number().int().min(1024).max(10 * 1024 * 1024).default(1024 * 1024),
    /** Optional UNAUTHENTICATED metadata path (e.g. /__meta) used only to label the run with the target's serializer version. */
    meta_path: z.string().regex(/^\/[A-Za-z0-9_./-]{0,100}$/).optional(),
  }).strict(),
  /** Target-API credentials: only the NAME of an environment variable. A token can never live in this file. */
  identities: z.record(identityName, z.object({ token_env: envName }).strict()),
  policy_file: z.string().min(1).max(300),
  endpoints: z.array(EndpointSchema).min(1).max(1000),
  /** Central-backend credentials are a completely separate secret. */
  backend: z.object({
    url: httpUrl,
    agent_token_env: envName.default('FIELDFENCE_AGENT_TOKEN'),
    timeout_ms: z.number().int().min(100).max(120_000).default(10_000),
  }).strict().optional(),
  evidence: z.object({ key_env: envName.default('FIELDFENCE_EVIDENCE_KEY') }).strict().default({ key_env: 'FIELDFENCE_EVIDENCE_KEY' }),
}).strict();
export type AgentConfig = z.infer<typeof ConfigSchema>;
export type EndpointDef = z.infer<typeof EndpointSchema>;

const PolicyFileSchema = z.object({
  rules: z.record(z.string(), z.object({ allow: z.array(z.string()).optional(), deny: z.array(z.string()).optional() }).strict()),
}).passthrough();

export interface LoadedConfig {
  config: AgentConfig;
  policies: Record<string, RolePolicy>;
  policyFingerprint: string;
  configFingerprint: string;
  dir: string;
}

export function validateConfigObject(raw: unknown): AgentConfig {
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError('invalid config: ' + parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
  }
  const c = parsed.data;
  const ids = new Set<string>();
  for (const e of c.endpoints) {
    if (ids.has(e.id)) throw new ConfigError(`duplicate endpoint id "${e.id}"`);
    ids.add(e.id);
    if (!c.identities[e.identity]) throw new ConfigError(`endpoint "${e.id}" uses undeclared identity "${e.identity}"`);
  }
  if (c.backend) {
    if (new URL(c.backend.url).origin === new URL(c.target.base_url).origin) {
      throw new ConfigError('backend.url must not be the same origin as target.base_url (agent credentials and target credentials must never share a host)');
    }
    const clash = Object.entries(c.identities).find(([, v]) => v.token_env === c.backend!.agent_token_env);
    if (clash) throw new ConfigError(`backend.agent_token_env must differ from every identity token_env (clashes with "${clash[0]}")`);
  }
  return c;
}

export function loadConfig(file: string, opts: { overrides?: import('@fieldfence/contract').PolicyOverrides } = {}): LoadedConfig & { overridesApplied: number; overridesUnknownKeys: string[] } {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf-8')); }
  catch (e) { throw new ConfigError(`cannot read config ${file}: ${(e as NodeJS.ErrnoException).code ?? 'invalid JSON'}`); }
  const config = validateConfigObject(raw);
  const dir = dirname(resolve(file));
  let policyRaw: unknown;
  try { policyRaw = JSON.parse(readFileSync(resolve(dir, config.policy_file), 'utf-8')); }
  catch (e) { throw new ConfigError(`cannot read policy_file: ${(e as NodeJS.ErrnoException).code ?? 'invalid JSON'}`); }
  const pf = PolicyFileSchema.safeParse(policyRaw);
  if (!pf.success) throw new ConfigError('invalid policy file: ' + pf.error.issues[0]?.message);
  let policies = pf.data.rules as Record<string, RolePolicy>;
  let overridesApplied = 0; let overridesUnknownKeys: string[] = [];
  if (opts.overrides) { const r = applyOverrides(policies, opts.overrides); policies = r.policies; overridesApplied = r.applied; overridesUnknownKeys = r.unknownKeys; }
  // The fingerprint covers the EFFECTIVE policy (file + reviews), so the backend can see that the policy a run used changed.
  const policyFingerprint = sha256Hex(canonicalJson(policies));
  const configFingerprint = sha256Hex(canonicalJson({
    origin: new URL(config.target.base_url).origin,
    identities: Object.keys(config.identities).sort(),
    endpoints: config.endpoints,
    policyFingerprint,
  }));
  return { config, policies, policyFingerprint, configFingerprint, dir, overridesApplied, overridesUnknownKeys };
}

/** Read target tokens from the environment. Reports only variable NAMES, never values. */
export function resolveTargetTokens(config: AgentConfig, env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  const missing: string[] = [];
  const used = new Set(config.endpoints.map((e) => e.identity));
  for (const [name, spec] of Object.entries(config.identities)) {
    if (!used.has(name)) continue;
    const v = env[spec.token_env];
    if (!v || v.length < 16) missing.push(spec.token_env);
    else out[name] = v;
  }
  if (missing.length) throw new ConfigError(`missing or too-short target token environment variable(s): ${missing.join(', ')}`);
  return out;
}
