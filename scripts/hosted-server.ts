// Single-service hosted demo runner for FieldFence.
// Runs the REAL Target API (serializer.v2, loopback-only), REAL Central Backend (Express + node:sqlite),
// and REAL @fieldfence/agent evaluator inside one container with automatic startup seeding.
//
// Security notes:
// - Target API binds to 127.0.0.1 only; target tokens never leave this process or reach the backend DB.
// - Admin user gets a CSPRNG password (or FIELDFENCE_ADMIN_PASSWORD env var); never displayed in the UI.
// - Limited "reviewer" account can view findings and record Allow/Block/Waive decisions only.
// - Demo scan button runs a fixed scan against the bundled loopback target; no user URLs/tokens/commands.
// - Data is synthetic and resets automatically on restart.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Server } from 'node:http';
import { createApp as createTargetApp } from '../packages/target-api/src/app';
import serializerV2 from '../packages/target-api/src/variants/serializer.v2';
import { createApp as createBackendApp } from '../packages/backend/src/app';
import { ensureAdmin } from '../packages/backend/src/bootstrap';
import { loadConfig as loadBackendConfig } from '../packages/backend/src/config';
import { migrate, openDb, resetData } from '../packages/backend/src/db';
import { policyOverrides } from '../packages/backend/src/reviews';
import { generateAgentToken, hashPassword } from '../packages/backend/src/security';
import { SseHub } from '../packages/backend/src/sse';
import { loadConfig as loadAgentConfig } from '../packages/agent/src/config';
import { resolveEvidenceKey } from '../packages/agent/src/evidence';
import { runAll, runExitCode, summarize } from '../packages/agent/src/run';
import { submitRun } from '../packages/agent/src/submit';

const ROOT = resolve(__dirname, '..');
const log = (s: string) => console.log(`[hosted ${new Date().toISOString()}] ${s}`);

function listen(app: { listen: (port: number, host: string, cb: () => void) => Server }, port: number, host: string): Promise<Server> {
  return new Promise((res) => { const s = app.listen(port, host, () => res(s)); });
}

async function main(): Promise<void> {
  const publicPort = Number(process.env.PORT ?? process.env.FIELDFENCE_PORT ?? 4200);
  const publicHost = process.env.FIELDFENCE_HOST ?? '0.0.0.0';
  const targetPort = Number(process.env.TARGET_PORT ?? 4100);
  const dbPath = process.env.FIELDFENCE_DB_PATH ?? join(ROOT, 'data', 'hosted-demo.db');
  const staticDir = process.env.FIELDFENCE_STATIC_DIR ?? join(ROOT, 'packages', 'dashboard', 'dist');

  // Ephemeral strong target tokens (kept only in memory; never exposed or sent to backend)
  const randTok = () => randomBytes(24).toString('hex');
  const targetTokens = {
    s101: randTok(),
    faculty_a: randTok(),
    faculty_b: randTok(),
    admin1: randTok(),
  };

  // 1. Start internal loopback-only Target API using exact v2 demo scenario (risk_flag + grade_explanation "Curved +4")
  const targetApp = createTargetApp({
    serializer: serializerV2,
    tokens: targetTokens,
    seeded: false,
    meta: { version: 'v2', added_fields: ['risk_flag', 'grade_explanation'] },
  });
  const targetServer = await listen(targetApp, targetPort, '127.0.0.1');
  log(`internal target API listening on http://127.0.0.1:${targetPort} (serializer=v2)`);

  // 2. Configure & migrate Backend DB
  const adminPassword = process.env.FIELDFENCE_ADMIN_PASSWORD || randomBytes(18).toString('base64url');
  const reviewerUsername = process.env.FIELDFENCE_REVIEWER_USERNAME || 'reviewer';
  const reviewerPasswordEnv = process.env.FIELDFENCE_REVIEWER_PASSWORD;
  if (!reviewerPasswordEnv && process.env.NODE_ENV === 'production') {
    throw new Error('FIELDFENCE_REVIEWER_PASSWORD must be configured in production.');
  }
  const reviewerPassword = reviewerPasswordEnv || randomBytes(16).toString('base64url');
  if (!reviewerPasswordEnv) {
    log('FIELDFENCE_REVIEWER_PASSWORD not set; generated an ephemeral in-memory password for local testing (value not logged).');
  }

  const cfg = loadBackendConfig({
    FIELDFENCE_PORT: String(publicPort),
    FIELDFENCE_HOST: publicHost,
    FIELDFENCE_DB_PATH: dbPath,
    FIELDFENCE_STATIC_DIR: staticDir,
    FIELDFENCE_ADMIN_USERNAME: 'admin',
    FIELDFENCE_ADMIN_PASSWORD: adminPassword,
    FIELDFENCE_TRUST_PROXY: 'true',
    FIELDFENCE_COOKIE_SECURE: 'auto',
    FIELDFENCE_ALLOWED_ORIGINS: process.env.FIELDFENCE_ALLOWED_ORIGINS ?? '',
  });
  const db = openDb(cfg.dbPath);
  migrate(db);
  await ensureAdmin(db, cfg);

  // Ensure limited demo reviewer account exists with role = 'reviewer'
  const existingRev = db.prepare('SELECT id FROM users WHERE username = ?').get(reviewerUsername) as { id: number } | undefined;
  const revHash = await hashPassword(reviewerPassword, cfg.bcryptCost);
  if (!existingRev) {
    db.prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?,?,?,?)')
      .run(reviewerUsername, revHash, 'reviewer', new Date().toISOString());
    log(`created limited reviewer account "${reviewerUsername}"`);
  } else {
    db.prepare("UPDATE users SET password_hash = ?, role = 'reviewer' WHERE username = ?")
      .run(revHash, reviewerUsername);
  }

  // Create fresh internal demo agent token (kept in memory only)
  db.prepare("DELETE FROM agents WHERE name = 'demo-agent'").run();
  const ag = generateAgentToken();
  db.prepare('INSERT INTO agents (id, name, token_hash, created_at, created_by) VALUES (?,?,?,?,?)')
    .run(ag.agentId, 'demo-agent', ag.tokenHash, new Date().toISOString(), 'system');

  const agentConfigPath = join(ROOT, 'demo', 'agent.config.json');
  const evidenceKey = resolveEvidenceKey(process.env, 'FIELDFENCE_EVIDENCE_KEY', false);
  let scanSeq = 0;

  async function runFixedScan(labelPrefix: string) {
    scanSeq++;
    const overrides = policyOverrides(db);
    const loaded = loadAgentConfig(agentConfigPath, { overrides: overrides.decision_count > 0 ? overrides : undefined });
    // Ensure agent targets the internal loopback port started in this process
    loaded.config.target.base_url = `http://127.0.0.1:${targetPort}`;
    const label = `${labelPrefix}-${scanSeq}`;
    const sub = await runAll(loaded, { runLabel: label, tokens: targetTokens, evidenceKey });
    await submitRun(sub, { backendUrl: `http://127.0.0.1:${publicPort}`, agentToken: ag.token, timeoutMs: 10_000 });
    const summary = summarize(sub.results);
    const exit_code = runExitCode(sub.results, false);
    log(`demo scan ${label} complete: exit=${exit_code} ${JSON.stringify(summary)}`);
    return { run_id: sub.run.run_id, verdict_counts: summary, exit_code };
  }

  async function resetAndSeed() {
    resetData(db, { keepAgents: true });
    // Keep users and internal agent; re-run clean initial seed
    scanSeq = 0;
    return runFixedScan('demo-seed');
  }

  const hub = new SseHub(db, cfg.maxSseClients);
  const backendApp = createBackendApp({
    db, cfg, hub, log,
    demo: {
      enabled: true,
      reviewerUsername,
      reviewerHint: null,
      scan: () => runFixedScan('demo-scan'),
      reset: () => resetAndSeed(),
    },
  });

  const backendServer = await listen(backendApp, cfg.port, cfg.host);
  log(`public FieldFence server listening on http://${cfg.host}:${cfg.port}`);

  // 3. Seed initial findings automatically on startup so cold starts always show BLOCKED + REVIEW
  await runFixedScan('demo-seed');
  log('initial synthetic demo seeded (risk_flag BLOCKED, grade_explanation REVIEW)');

  const stop = (sig: string) => {
    log(`${sig} received, shutting down`);
    hub.close();
    backendServer.close(() => {
      targetServer.close(() => {
        try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch { /* ignore */ }
        process.exit(0);
      });
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  void readFileSync;
}

main().catch((e) => {
  console.error('[hosted] fatal:', e instanceof Error ? e.message : 'unknown error');
  process.exit(1);
});
