// ACCURACY BENCHMARK — 20 planted field leaks (different shapes) + 12 benign-variation endpoints, run through the REAL agent CLI against a mock API.
// Black box: the mock server decides what each role receives; the expected verdicts are written here, not derived from the detector.
// This is a self-test of known leak SHAPES written by the tool's authors. It is NOT an independent measurement of real-world recall (see docs/ACCURACY.md).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { PKG, freePort } from './harness';
/** Async on purpose: the mock API lives in THIS process, so a synchronous spawn would deadlock it. */
function runCli(cwd: string, file: string, args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ['--import', 'tsx', file, ...args], { cwd, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NODE_NO_WARNINGS: '1', ...env } });
    let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
    const t = setTimeout(() => c.kill('SIGKILL'), 120000); c.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}

import { ROLES, TOK, paths, base, L, CLEAN, type J, type Role } from './leak-fixtures';
let srv: Server; let port = 0; let dir = ''; let leakOut: any; let leakRun: { code: number | null; out: string }; let cleanOut: any; let cleanRun: { code: number | null; out: string };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ff-acc-'));
  const roleOf = (auth: string | undefined): Role | null => ROLES.find((r) => auth === `Bearer ${TOK[r]}`) ?? null;
  srv = createServer((req, res) => {
    const role = roleOf(req.headers.authorization); const id = (req.url ?? '').split('/').pop() ?? '';
    if (!role) { res.writeHead(401).end('{}'); return; }
    const leak = L.find((x) => x.id === id); const clean = CLEAN.find((x) => x.id === id);
    let body: J = base(); let status = 200;
    if (leak) { if (leak.to.includes(role) || leak.allowedFor?.includes(role)) body = leak.apply(body); }
    else if (clean) { body = clean.apply(body, role); status = clean.status?.(role) ?? 200; if (status === 403) body = { error: 'forbidden' }; }
    else { res.writeHead(404).end('{}'); return; }
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  port = await freePort(); await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()));

  const mk = async (name: string, ids: string[], policyFor: (id: string, r: Role) => { allow: string[]; deny: string[] }, expStatus?: (id: string, r: Role) => number) => {
    const cfg = { target: { base_url: `http://127.0.0.1:${port}`, timeout_ms: 5000, max_body_bytes: 1048576, meta_path: '/__none' }, identities: Object.fromEntries(ROLES.map((r) => [r, { token_env: `ACC_TOKEN_${r.toUpperCase()}` }])),
      policy_file: `${name}.policy.json`, endpoints: ids.flatMap((id) => ROLES.map((r) => ({ id: `${id}-${r}`, identity: r, path: `/c/${id}`, expected_status: expStatus?.(id, r) ?? 200 }))) };
    const rules: Record<string, J> = {}; for (const id of ids) for (const r of ROLES) rules[`${r}|/c/${id}`] = policyFor(id, r);
    writeFileSync(join(dir, `${name}.config.json`), JSON.stringify(cfg)); writeFileSync(join(dir, `${name}.policy.json`), JSON.stringify({ revision: 1, note: 'benchmark', rules }));
    const env = { ACC_TOKEN_STUDENT: TOK.student, ACC_TOKEN_FACULTY: TOK.faculty, ACC_TOKEN_ADMIN: TOK.admin, FIELDFENCE_EVIDENCE_KEY: 'k'.repeat(40) };
    const run = await runCli(PKG('agent'), 'src/cli.ts', ['run', '--config', join(dir, `${name}.config.json`), '--run-label', name, '--out', join(dir, `${name}.out.json`)], env);
    if (process.env.FF_DEBUG) console.log('CLI_OUT', run.code, run.out.slice(0, 1200));
    return { run, out: JSON.parse(readFileSync(join(dir, `${name}.out.json`), 'utf-8')) };
  };
  // Policy = "what each role is SUPPOSED to see": the clean baseline paths, plus per-role explicit DENY of the leaked field.
  const baseAllow = (r: Role, extra: string[] = []) => [...new Set([...paths(base()), ...extra])];
  const a = await mk('leaks', L.map((x) => x.id), (id, r) => {
    const l = L.find((x) => x.id === id)!; const full = l.apply(base()); const fieldPaths = paths(full).filter((p) => !paths(base()).includes(p));
    const sees = l.allowedFor?.includes(r);
    return sees ? { allow: paths(full), deny: [] } : { allow: baseAllow(r).filter((p) => p !== '' && (id !== 'L17' || !p.startsWith('x'))).concat(id === 'L17' ? ['data.items[].sku'] : []), deny: fieldPaths.length ? [l.field.replace(/\[\]$/, '[]')] : [l.field] };
  });
  leakRun = a.run; leakOut = a.out;
  const b = await mk('clean', CLEAN.map((x) => x.id), (id, r) => ({ allow: [...new Set([...paths(base()), 'admin_notes'])].filter((p) => id !== 'C12' ? p !== 'admin_notes' || r === 'admin' : true), deny: [] }), (id, r) => (id === 'C10' && r === 'student' ? 403 : 200));
  cleanRun = b.run; cleanOut = b.out;
});
after(async () => { if (process.env.FF_KEEP) console.log('KEEP', dir); else rmSync(dir, { recursive: true, force: true }); srv?.close(); });

const rows = (o: J): J[] => o.results ?? o.submission?.results ?? [];

/** By the FROZEN container rule an empty array has no children to judge, so it can only ever be UNREVIEWED_CONTAINER (a REVIEW notice), never a confirmed breach. */
const REVIEW_ONLY = new Set(['L09']);

test('ACCURACY — every planted leak is surfaced; all but one as a confirmed breach on the right role and field; other roles are not flagged', () => {
  const rs = rows(leakOut); assert.equal(rs.length, L.length * ROLES.length, `got ${rs.length}\n${leakRun.out.slice(0, 600)}`);
  const confirmed: string[] = []; const review: string[] = []; const missed: string[] = []; let wrongRole = 0;
  for (const l of L) {
    let status: 'confirmed' | 'review' | 'missed' = 'confirmed';
    for (const r of ROLES) {
      const row = rs.find((x: J) => x.path === `/c/${l.id}` && x.identity === r); assert.ok(row, `${l.id}/${r} missing`);
      const flagged = l.to.includes(r);
      if (!flagged) { if (row.verdict === 'CONFIRMED_BOPLA') wrongRole++; continue; }
      if (REVIEW_ONLY.has(l.id)) { if (row.verdict === 'DRIFT' && row.bopla.drift.includes(l.field)) { if (status !== 'missed') status = 'review'; } else status = 'missed'; }
      else if (row.verdict === 'CONFIRMED_BOPLA' && row.bopla.breaches.includes(l.field)) { /* ok */ } else status = 'missed';
    }
    (status === 'confirmed' ? confirmed : status === 'review' ? review : missed).push(l.id);
  }
  console.log(`ACCURACY_LEAKS planted=${L.length} confirmed=${confirmed.length} review_only=${review.length}[${review.join(',')}] missed=${missed.length}[${missed.join(',')}] flagged_on_wrong_role=${wrongRole} exit=${leakRun.code}`);
  assert.deepEqual(missed, []); assert.equal(wrongRole, 0); assert.deepEqual(review, ['L09']); assert.equal(confirmed.length, 19); assert.equal(leakRun.code, 1);
});

test('ACCURACY — benign variations: zero confirmed findings; the only notice is the documented empty-list REVIEW', () => {
  const rs = rows(cleanOut); assert.equal(rs.length, CLEAN.length * ROLES.length, cleanRun.out.slice(0, 800));
  const confirmed = rs.filter((x: J) => /^CONFIRMED|^STATUS|^OPERATIONAL/.test(x.verdict));
  const notices = rs.filter((x: J) => x.verdict === 'DRIFT');
  console.log(`ACCURACY_CLEAN benign_endpoints=${CLEAN.length} role_checks=${rs.length} false_confirmed=${confirmed.length} review_notices=${notices.length}[${[...new Set(notices.map((x: J) => x.path))].join(',')}] exit=${cleanRun.code}`);
  assert.deepEqual(confirmed.map((x: J) => x.path), []);
  assert.deepEqual([...new Set(notices.map((x: J) => x.path))], ['/c/C06'], 'an allowed list that becomes empty is surfaced for review by the frozen container rule');
  assert.equal(cleanRun.code, 0);
});
