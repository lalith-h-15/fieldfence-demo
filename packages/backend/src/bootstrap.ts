import { appendEvent } from './events';
import type { Config } from './config';
import { tx } from './db';
import type { Db } from './db';
import { generateAgentToken, hashPassword } from './security';

/** Creates the first dashboard user from FIELDFENCE_ADMIN_PASSWORD, only when no user exists. Never overwrites an existing user. */
export async function ensureAdmin(db: Db, cfg: Config): Promise<'created' | 'exists' | 'none'> {
  const n = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  if (n > 0) return 'exists';
  if (!cfg.adminPassword) return 'none';
  const hash = await hashPassword(cfg.adminPassword, cfg.bcryptCost);
  db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)').run(cfg.adminUsername, hash, new Date().toISOString());
  return 'created';
}

const REVIEWER_USERNAME_RE = /^[A-Za-z0-9_.-]{3,40}$/;

/**
 * Idempotently provisions the restricted hosted-demo reviewer account with role='reviewer'.
 * Runs atomically inside a transaction so repeated or concurrent startups never duplicate or corrupt the row.
 * Never trims or mutates the password, and never logs credentials or hashes.
 */
export async function ensureReviewer(
  db: Db,
  cfg: Config,
  opts: { username: string; password: string },
): Promise<'created' | 'updated'> {
  const username = opts.username.trim();
  if (!REVIEWER_USERNAME_RE.test(username)) {
    throw new Error('FIELDFENCE_REVIEWER_USERNAME must be 3-40 characters: letters, digits, _, ., -.');
  }
  if (username === cfg.adminUsername) {
    throw new Error('FIELDFENCE_REVIEWER_USERNAME must not match FIELDFENCE_ADMIN_USERNAME.');
  }
  if (typeof opts.password !== 'string' || opts.password.length === 0 || opts.password.trim().length === 0) {
    throw new Error('FIELDFENCE_REVIEWER_PASSWORD must be a non-empty string.');
  }
  const hash = await hashPassword(opts.password, cfg.bcryptCost);
  const now = new Date().toISOString();
  const outcome = tx(db, (): 'created' | 'updated' => {
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: number } | undefined;
    db.prepare(
      `INSERT INTO users (username, password_hash, role, created_at)
       VALUES (?, ?, 'reviewer', ?)
       ON CONFLICT(username) DO UPDATE SET
         password_hash = excluded.password_hash,
         role = 'reviewer'`,
    ).run(username, hash, now);
    const verified = db.prepare('SELECT id, role, password_hash FROM users WHERE username = ?').get(username) as
      | { id: number; role: string; password_hash: string }
      | undefined;
    if (!verified || verified.role !== 'reviewer' || !/^\$2[aby]\$\d\d\$/.test(verified.password_hash)) {
      throw new Error('Reviewer account provisioning verification failed.');
    }
    return existing ? 'updated' : 'created';
  });
  return outcome;
}

export async function setAdminPassword(db: Db, cfg: Config, username: string, password: string): Promise<void> {
  const hash = await hashPassword(password, cfg.bcryptCost);
  const r = db.prepare('UPDATE users SET password_hash = ? WHERE username = ?').run(hash, username);
  if (Number(r.changes) === 0) db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)').run(username, hash, new Date().toISOString());
  db.prepare('DELETE FROM sessions').run(); // a password change invalidates every existing session
}

/** Provisioning without the dashboard (used by the admin CLI and demo scripts). The raw token is returned once. */
export function createAgent(db: Db, name: string, createdBy: string): { agentId: string; token: string } {
  const t = generateAgentToken();
  tx(db, () => {
    db.prepare('INSERT INTO agents (id, name, token_hash, created_at, created_by) VALUES (?,?,?,?,?)').run(t.agentId, name, t.tokenHash, new Date().toISOString(), createdBy);
    appendEvent(db, 'agent.created', { agent_id: t.agentId, name });
  });
  return { agentId: t.agentId, token: t.token };
}
