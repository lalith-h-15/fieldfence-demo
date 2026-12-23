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
