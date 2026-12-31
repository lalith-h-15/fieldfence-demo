import { join } from 'node:path';
import { createApp } from './app';
import { ensureAdmin } from './bootstrap';
import { ConfigError, loadConfig } from './config';
import { migrate, openDb } from './db';
import { SseHub } from './sse';

// Optional env file (never committed). Real environment variables always win over the file.
const envFile = process.env.FIELDFENCE_ENV_FILE ?? join(__dirname, '..', '.env');
try { process.loadEnvFile(envFile); } catch { /* no env file: use the process environment */ }

const log = (s: string) => console.log(`[backend ${new Date().toISOString()}] ${s}`);

async function main(): Promise<void> {
  const cfg = loadConfig(process.env);
  const db = openDb(cfg.dbPath);
  const applied = migrate(db);
  if (applied.length) log(`applied migrations: ${applied.join(', ')}`);
  const admin = await ensureAdmin(db, cfg);
  if (admin === 'created') log(`created dashboard user "${cfg.adminUsername}" from FIELDFENCE_ADMIN_PASSWORD`);
  if (admin === 'none') log('WARNING: no dashboard user exists. Set FIELDFENCE_ADMIN_PASSWORD (>=12 chars) and restart, or run: npm run admin -w @fieldfence/backend -- set-password');

  const hub = new SseHub(db, cfg.maxSseClients);
  const app = createApp({ db, cfg, hub, log });
  const server = app.listen(cfg.port, cfg.host, () => {
    log(`listening on http://${cfg.host}:${cfg.port}  db=${cfg.dbPath}  origins=[${cfg.allowedOrigins.join(', ')}]`);
    if (!['127.0.0.1', '::1', 'localhost'].includes(cfg.host)) log('NOTE: bound to a non-loopback address; traffic is plain HTTP. See docs/SECURITY.md before exposing this beyond a trusted LAN.');
  });
  // Slowloris / hung-connection protection (SSE responses are exempt because they stream).
  server.headersTimeout = 15_000; server.requestTimeout = 60_000; server.keepAliveTimeout = 5_000;

  const stop = (sig: string) => {
    log(`${sig} received, shutting down`);
    hub.close();
    (app.locals.demo as { closeAll(): void } | undefined)?.closeAll();
    server.close(() => { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch { /* ignore */ } process.exit(0); });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT'));
}

main().catch((e: unknown) => {
  if (e instanceof ConfigError) { console.error(`[backend] ${e.message}`); process.exit(2); }
  console.error('[backend] fatal:', e instanceof Error ? e.message : 'unknown error'); process.exit(1);
});
