// Environment validation. The backend refuses to start on an unsafe or malformed configuration rather than
// silently falling back. Secrets are read here once and are never logged (see redactedConfig()).
import { z } from 'zod';

const WEAK = new Set(['password', 'passw0rd', 'changeme', 'change-me', 'admin', 'administrator', 'fieldfence', 'letmein', 'qwerty', 'welcome', 'secret']);

/** Weak = a well-known root with only digits/punctuation around it, an all-digit string, or one repeated character. */
export function isWeakPassword(pw: string): boolean {
  const lower = pw.toLowerCase();
  const root = lower.replace(/^[^a-z]+|[^a-z0-9]+$/g, '').replace(/[0-9!@#$%^&*._-]+$/, '');
  return WEAK.has(lower) || WEAK.has(root) || /^\d+$/.test(pw) || /^(.)\1+$/.test(pw);
}

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

export const EnvSchema = z.object({
  FIELDFENCE_PORT: z.coerce.number().int().min(0).max(65535).default(4200),
  /** Bind address. Default is loopback-only. For the two-computer demo set it to the LAN IP (or 0.0.0.0). */
  FIELDFENCE_HOST: z.string().min(1).default('127.0.0.1'),
  FIELDFENCE_DB_PATH: z.string().min(1).default('./data/fieldfence.db'),
  /** Comma-separated browser origins allowed to call the API cross-origin. Empty = same-origin only. */
  FIELDFENCE_ALLOWED_ORIGINS: z.string().default(''),
  FIELDFENCE_ADMIN_USERNAME: z.string().regex(/^[A-Za-z0-9_.-]{3,40}$/).default('admin'),
  /** Bootstrap password. Only used to create the first dashboard user when none exists. */
  FIELDFENCE_ADMIN_PASSWORD: z.string().optional(),
  FIELDFENCE_SESSION_TTL_HOURS: z.coerce.number().min(0.1).max(24 * 30).default(12),
  /** auto = Secure cookie only when the request is HTTPS; true = always; false = never (plain-HTTP LAN demo). */
  FIELDFENCE_COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),
  FIELDFENCE_TRUST_PROXY: bool.default(false),
  FIELDFENCE_EVENT_RETENTION: z.coerce.number().int().min(100).max(1_000_000).default(5000),
  FIELDFENCE_BCRYPT_COST: z.coerce.number().int().min(4).max(15).default(12),
  FIELDFENCE_AGENT_ONLINE_SECONDS: z.coerce.number().int().min(10).max(86400).default(300),
  FIELDFENCE_MAX_SSE_CLIENTS: z.coerce.number().int().min(1).max(10000).default(200),
  FIELDFENCE_STATIC_DIR: z.string().optional(),
  /** Public interactive demo (no login, isolated, rate-limited). Set to false to turn the public demo API off. */
  FIELDFENCE_PUBLIC_DEMO: bool.default(true),
}).strict().partial({ FIELDFENCE_ADMIN_PASSWORD: true });

export interface Config {
  port: number; host: string; dbPath: string; allowedOrigins: string[];
  adminUsername: string; adminPassword: string | undefined; sessionTtlMs: number;
  cookieSecure: 'auto' | 'true' | 'false'; trustProxy: boolean; eventRetention: number; bcryptCost: number;
  agentOnlineMs: number; maxSseClients: number; staticDir: string | undefined; publicDemo: boolean;
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const picked: Record<string, string | undefined> = {};
  for (const k of Object.keys(EnvSchema.shape)) picked[k] = env[k] === '' ? undefined : env[k];
  const r = EnvSchema.safeParse(picked);
  if (!r.success) {
    throw new ConfigError('Invalid configuration: ' + r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  const e = r.data;
  const origins = (e.FIELDFENCE_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const o of origins) {
    if (o === '*') throw new ConfigError('FIELDFENCE_ALLOWED_ORIGINS must not be a wildcard');
    let u: URL;
    try { u = new URL(o); } catch { throw new ConfigError(`FIELDFENCE_ALLOWED_ORIGINS: "${o}" is not a URL`); }
    if (u.origin !== o || !/^https?:$/.test(u.protocol)) throw new ConfigError(`FIELDFENCE_ALLOWED_ORIGINS: "${o}" must be a bare origin like http://192.168.1.10:4200`);
  }
  const pw = e.FIELDFENCE_ADMIN_PASSWORD;
  if (pw !== undefined) {
    if (pw.length < 12) throw new ConfigError('FIELDFENCE_ADMIN_PASSWORD must be at least 12 characters');
    if (isWeakPassword(pw)) throw new ConfigError('FIELDFENCE_ADMIN_PASSWORD is a well-known weak password');
  }
  return {
    port: e.FIELDFENCE_PORT, host: e.FIELDFENCE_HOST, dbPath: e.FIELDFENCE_DB_PATH, allowedOrigins: origins,
    adminUsername: e.FIELDFENCE_ADMIN_USERNAME, adminPassword: pw, sessionTtlMs: e.FIELDFENCE_SESSION_TTL_HOURS * 3600_000,
    cookieSecure: e.FIELDFENCE_COOKIE_SECURE, trustProxy: e.FIELDFENCE_TRUST_PROXY, eventRetention: e.FIELDFENCE_EVENT_RETENTION,
    bcryptCost: e.FIELDFENCE_BCRYPT_COST, agentOnlineMs: e.FIELDFENCE_AGENT_ONLINE_SECONDS * 1000,
    maxSseClients: e.FIELDFENCE_MAX_SSE_CLIENTS, staticDir: e.FIELDFENCE_STATIC_DIR, publicDemo: e.FIELDFENCE_PUBLIC_DEMO,
  };
}

/** Safe-to-display view of the configuration: secrets are replaced by booleans. */
export function redactedConfig(c: Config): Record<string, unknown> {
  return {
    host: c.host, port: c.port, allowed_origins: c.allowedOrigins, session_ttl_hours: c.sessionTtlMs / 3600_000,
    cookie_secure: c.cookieSecure, trust_proxy: c.trustProxy, event_retention: c.eventRetention,
    agent_online_seconds: c.agentOnlineMs / 1000, max_sse_clients: c.maxSseClients,
    admin_bootstrap_password_configured: c.adminPassword !== undefined, public_demo: c.publicDemo,
  };
}
