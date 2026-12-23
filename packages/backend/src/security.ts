// Credential handling. Agent tokens and dashboard sessions are two separate credential types stored in two separate
// tables, verified by two separate middlewares: one can never authenticate as the other.
import bcrypt from 'bcryptjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex'); const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

// ---- agent tokens:  ffa.<agent_id>.<secret> ---------------------------------------------------------------
// The secret is 256 random bits, so a fast hash is appropriate (nothing to brute-force); only the hash is stored.
export interface NewAgentToken { agentId: string; token: string; tokenHash: string }
export function generateAgentToken(): NewAgentToken {
  const agentId = 'ag_' + randomBytes(6).toString('hex');
  const secret = randomBytes(32).toString('base64url');
  return { agentId, token: `ffa.${agentId}.${secret}`, tokenHash: sha256(secret) };
}
export function parseAgentToken(token: string): { agentId: string; secret: string } | null {
  if (token.length > 200) return null;
  const m = /^ffa\.(ag_[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  return m ? { agentId: m[1]!, secret: m[2]! } : null;
}

// ---- dashboard passwords + sessions -------------------------------------------------------------------------
export const hashPassword = (pw: string, cost: number): Promise<string> => bcrypt.hash(pw, cost);
export const verifyPassword = (pw: string, hash: string): Promise<boolean> => bcrypt.compare(pw, hash);
// A real bcrypt hash of random data, compared against when the username is unknown so response time does not reveal valid usernames.
export const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 4);

export function newSessionId(): { id: string; hash: string } {
  const id = randomBytes(32).toString('base64url');
  return { id, hash: sha256(id) };
}

// ---- tiny in-memory rate limiter (no dependency, no external store) ----------------------------------------------
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number, private readonly now: () => number = Date.now) {}
  /** Records an attempt. Returns false when the key is over its limit (the attempt is still counted). */
  hit(key: string): boolean {
    const t = this.now();
    const arr = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    arr.push(t);
    this.hits.set(key, arr);
    if (this.hits.size > 10_000) this.prune();
    return arr.length <= this.max;
  }
  reset(key: string): void { this.hits.delete(key); }
  private prune(): void { const t = this.now(); for (const [k, v] of this.hits) if (v.every((x) => t - x >= this.windowMs)) this.hits.delete(k); }
}

/** Deterministic JSON (sorted keys, no whitespace) so the same content always hashes the same regardless of formatting or key order. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
}
