// Operator CLI. Secrets are read from the environment (never argv, so they stay out of shell history and `ps`).
//   FIELDFENCE_ADMIN_PASSWORD=... npm run admin -w @fieldfence/backend -- set-password [username]
//   npm run admin -w @fieldfence/backend -- create-agent <name>        (prints the token ONCE)
//   npm run admin -w @fieldfence/backend -- list-agents | revoke-agent <id> | reset-data [--keep-agents] --yes
import { join } from 'node:path';
import { createAgent, setAdminPassword } from './bootstrap';
import { loadConfig } from './config';
import { migrate, openDb, resetData } from './db';

try { process.loadEnvFile(process.env.FIELDFENCE_ENV_FILE ?? join(__dirname, '..', '.env')); } catch { /* optional */ }

async function main(): Promise<number> {
  const [cmd, ...args] = process.argv.slice(2);
  const cfg = loadConfig(process.env);
  const db = openDb(cfg.dbPath); migrate(db);
  switch (cmd) {
    case 'set-password': {
      const pw = process.env.FIELDFENCE_ADMIN_PASSWORD;
      if (!pw) { console.error('Set FIELDFENCE_ADMIN_PASSWORD in the environment (>= 12 characters).'); return 2; }
      await setAdminPassword(db, cfg, args[0] ?? cfg.adminUsername, pw);
      console.log(`password set for "${args[0] ?? cfg.adminUsername}"; all sessions invalidated`); return 0;
    }
    case 'create-agent': {
      const name = args[0];
      if (!name || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{2,59}$/.test(name)) { console.error('usage: create-agent <name>   (3-60 chars: letters, digits, space, _ . -)'); return 2; }
      const { agentId, token } = createAgent(db, name, 'cli');
      console.log(`agent_id=${agentId}\nFIELDFENCE_AGENT_TOKEN=${token}\n# This token is shown ONCE and cannot be recovered. Only its hash is stored.`); return 0;
    }
    case 'list-agents': {
      for (const a of db.prepare('SELECT id, name, created_at, revoked_at, last_seen_at FROM agents ORDER BY created_at').all() as Record<string, unknown>[]) console.log(`${a.id}  ${a.revoked_at ? 'REVOKED' : 'active '}  ${a.name}  last_seen=${a.last_seen_at ?? '-'}`);
      return 0;
    }
    case 'revoke-agent': {
      const r = db.prepare('UPDATE agents SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(new Date().toISOString(), args[0] ?? '');
      console.log(Number(r.changes) ? 'revoked' : 'no active agent with that id'); return Number(r.changes) ? 0 : 1;
    }
    case 'reset-data': {
      if (!args.includes('--yes')) { console.error('This deletes ALL runs, executions, findings, evidence and events. Re-run with --yes.'); return 2; }
      resetData(db, { keepAgents: args.includes('--keep-agents') }); console.log('data reset (schema and dashboard users kept)'); return 0;
    }
    default: console.error('commands: set-password | create-agent <name> | list-agents | revoke-agent <id> | reset-data --yes [--keep-agents]'); return 2;
  }
}
main().then((c) => { process.exitCode = c; }, (e: unknown) => { console.error(e instanceof Error ? e.message : 'error'); process.exitCode = 1; });
