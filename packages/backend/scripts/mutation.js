#!/usr/bin/env node
'use strict';
// Mutation harness for the backend's security / authorization / classification decisions.
// Each mutant is a one-line source change; the targeted tests must FAIL ("killed"). A survivor = an unprotected behaviour.
// Originals are always restored byte-for-byte (hash-verified), even on crash or Ctrl-C.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const pkg = path.join(__dirname, '..');
const A = ['test/auth.test.ts'], I = ['test/ingest.test.ts'], Q = ['test/queries.test.ts'], S = ['test/sse.test.ts'], D = ['test/config-db.test.ts'], R = ['test/reviews.test.ts'];

const MUTANTS = [
  ['review: custom policy_key ignored in the queue', 'src/reviews.ts', "SELECT COALESCE(json_extract(e.result_json, '$.policy_key'), f.identity || '|' || f.path) AS policy_key, f.identity", "SELECT f.identity || '|' || f.path AS policy_key, f.identity", R],
  ['review: custom policy_key ignored when recording a decision', 'src/reviews.ts', "f.property_path, COALESCE(json_extract(e.result_json, '$.policy_key'), f.identity || '|' || f.path) AS policy_key\n", "f.property_path, f.identity || '|' || f.path AS policy_key\n", R],
  ['review: endpoints sharing one policy key not merged', 'src/reviews.ts', "GROUP BY COALESCE(json_extract(e.result_json, '$.policy_key'), f.identity || '|' || f.path), f.property_path", "GROUP BY f.identity, f.path, f.property_path", R],
  // ---- review queue (decisions are the product: who decided what, and what the agent is told)
  ['review: reviewer name taken from the request body', 'src/app.ts', "(req.body ?? {}) as DecisionInput, res.locals.user!.username)", "(req.body ?? {}) as DecisionInput, String((req.body as { reviewer?: string })?.reviewer ?? res.locals.user!.username))", R],
  ['review: BLOCK/WAIVE accepted without a reason', 'src/reviews.ts', "if (decision !== 'ALLOW' && note.trim().length < 3) throw", "if (false) throw", R],
  ['review: expired waiver stays waived', 'src/reviews.ts', "exp <= now ? 'PENDING' : 'WAIVED'", "exp <= now ? 'WAIVED' : 'WAIVED'", R],
  ['review: confirmed breach can be waived/allowed', 'src/reviews.ts', "if (f.class !== 'UNREVIEWED_DRIFT') throw", "if (false) throw", R],
  ['review: current decision = oldest instead of newest', 'src/reviews.ts', "ORDER BY id DESC LIMIT 1').get(key, prop)", "ORDER BY id ASC LIMIT 1').get(key, prop)", R],
  ['review: WAIVE exported as a policy change', 'src/reviews.ts', "AND d.decision IN ('ALLOW','BLOCK')", "AND d.decision IN ('ALLOW','BLOCK','WAIVE')", R],
  ['review: agent policy endpoint without agent auth', 'src/app.ts', "app.get(POLICY_OVERRIDES_PATH, requireAgent,", "app.get(POLICY_OVERRIDES_PATH,", R],
  ['review: policy endpoint cacheable', 'src/app.ts', "res.setHeader('Cache-Control', 'no-store'); res.json(policyOverrides(db));", "res.json(policyOverrides(db));", R],
  ['review: waiver expiry may be years away', 'src/reviews.ts', "|| t > now.getTime() + 365 * 86400_000)", ")", R],
  ['review: wildcard/array-container paths accepted', 'src/reviews.ts', "if (!PROPERTY_PATH_RE.test(prop)) throw", "if (false) throw", R],
  ['review: decision event not emitted', 'src/reviews.ts', "appendEvent(db, 'review.decided',", "void (db, 'review.decided',", R],
  // ---- agent authentication
  ['revoked agent token still accepted', 'src/app.ts', '&& !!row && !row.revoked_at;', '&& !!row;', A],
  ['agent secret not compared', 'src/app.ts', 'const ok = safeEqualHex(row?.token_hash ?? \'0\'.repeat(64), sha256(parsed.secret)) && !!row', 'const ok = true && !!row', A],
  ['failed agent auth not rate limited', 'src/app.ts', "if (!authFail.hit(ip(req))) throw new HttpError(429", "if (false) throw new HttpError(429", A],
  // ---- dashboard session / CSRF / CORS
  ['dashboard session not required', 'src/app.ts', "if (!u) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in required.');\n    res.locals.user = u;", "res.locals.user = u as never;", A],
  ['CSRF header not required', 'src/app.ts', "if (req.headers[CSRF_HEADER] !== '1') throw", "if (false) throw", A],
  ['Origin check removed', 'src/app.ts', 'if (origin && !origins.has(origin) &&', 'if (false && !origins.has(origin) &&', A],
  ['CORS echoes any origin', 'src/app.ts', 'if (origin && origins.has(origin)) {', 'if (origin) {', A],
  ['login not rate limited', 'src/app.ts', 'if (!loginIp.hit(ip(req)) || !loginUser.hit(loginKey)) throw', 'if (false) throw', A],
  ['session cookie not HttpOnly', 'src/app.ts', 'Path=/; HttpOnly; SameSite=Strict;', 'Path=/; SameSite=Strict;', A],
  ['logout does not invalidate the session', 'src/app.ts', "if (id) db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(id));", '', A],
  ['agent token stored in clear', 'src/security.ts', 'tokenHash: sha256(secret)', 'tokenHash: secret', A],
  // ---- submission validation (the server never trusts a claimed verdict)
  ['claimed decisions not re-checked', 'src/app.ts', 'const problems = checkSubmission(sub);', 'const problems: string[] = [];', I],
  ['idempotency-key mismatch ignored', 'src/app.ts', "if (idem !== undefined && idem !== sub.run.run_id) throw", "if (false) throw", I],
  ['unknown content-type accepted', 'src/app.ts', "if (!/^application\\/json(\\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw", "if (false) throw", I],
  ['verdict not re-derived', 'src/consistency.ts', 'if (v !== r.verdict) p.push(', 'if (false) p.push(', I],
  ['observation decision not re-derived', 'src/consistency.ts', 'if (o.decision !== decide(o.policy_state, o.presence)) p.push(', 'if (false) p.push(', I],
  ['BOPLA accepted for non-2xx / 204', 'src/consistency.ts', 'if (hasBopla && !eligibleStatus) p.push(', 'if (false) p.push(', I],
  ['5xx may be claimed as any status result', 'src/consistency.ts', "if (s !== null && s >= 500 && r.status_result !== 'HTTP_SERVER_ERROR'", "if (false && s !== null && s >= 500 && r.status_result !== 'HTTP_SERVER_ERROR'", I],
  ['PASS with non-zero exit accepted', 'src/consistency.ts', "if (['PASS', 'DRIFT', 'NOT_EVALUATED'].includes(r.verdict) && x !== 0) p.push(", "if (false) p.push(", I],
  ['evidence not tied to breach/drift paths', 'src/consistency.ts', 'if (!same(evPaths, [...breaches, ...drift])) p.push(', 'if (false) p.push(', I],
  ['breach list not re-derived', 'src/consistency.ts', 'if (!same(b.breaches, breaches)) p.push(', 'if (false) p.push(', I],
  // ---- classification (drift must never become a security finding)
  ['drift stored as confirmed BOPLA', 'src/findings.ts', "add('UNREVIEWED_DRIFT', o.property_path,", "add('CONFIRMED_BOPLA', o.property_path,", I],
  ['drift severity inflated', 'src/findings.ts', "UNREVIEWED_DRIFT: { category: 'DRIFT', severity: 'REVIEW' }", "UNREVIEWED_DRIFT: { category: 'SECURITY', severity: 'HIGH' }", I],
  ['operational errors become security findings', 'src/findings.ts', "OPERATIONAL_ERROR: { category: 'OPERATIONAL', severity: 'INFO' }", "OPERATIONAL_ERROR: { category: 'SECURITY', severity: 'HIGH' }", I],
  ['BFLA severity lowered', 'src/findings.ts', "BFLA_VIOLATION: { category: 'SECURITY', severity: 'CRITICAL' }", "BFLA_VIOLATION: { category: 'SECURITY', severity: 'HIGH' }", I],
  // ---- idempotency / atomicity
  ['replay with different payload overwrites instead of 409', 'src/ingest.ts', 'existing.agent_id === agent.id && existing.payload_sha256 === payloadSha', 'existing.agent_id === agent.id', I],
  ['another agent may replay/own a run_id', 'src/ingest.ts', 'existing.agent_id === agent.id && existing.payload_sha256 === payloadSha', 'existing.payload_sha256 === payloadSha', I],
  ['transaction does not roll back', 'src/db.ts', "try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e;", 'throw e;', I],
  // ---- read models
  ['"active" picks the OLDEST execution', 'src/queries.ts', 'ORDER BY e2.started_at DESC, e2.rowid DESC LIMIT 1))', 'ORDER BY e2.started_at ASC, e2.rowid ASC LIMIT 1))', Q],
  ['benchmark data included in default view', 'src/queries.ts', "if (mode === 'all') return '1=1';", "return '1=1';", Q],
  ['drift counted as confirmed security', 'src/queries.ts', "confirmed_security_active: cat('SECURITY', true)", "confirmed_security_active: cat('SECURITY', true) + cat('DRIFT', true)", Q],
  // ---- SSE
  ['stream does not replay missed events', 'src/sse.ts', 'client.cursor = lastId; // replay everything the client missed', 'client.cursor = top;', S],
  ['cursor-ahead reset not signalled', 'src/sse.ts', 'lastId > top ||', 'false ||', S],
  ['max stream clients not enforced', 'src/sse.ts', 'if (this.clients.size >= this.maxClients) return false;', '', S],
  ['logged-out sessions keep their stream', 'src/sse.ts', 'if (!c.valid()) { this.drop(c); continue; }', '', S],
  ['SSE does not require a session', 'src/app.ts', "guarded.use(requireSession);", "guarded.use((_r, rs, n) => { rs.locals.user = { username: 'x', sessionHash: 'x' } as never; n(); });", S],
  // ---- configuration
  ['weak admin password accepted', 'src/config.ts', 'if (isWeakPassword(pw)) throw', 'if (false) throw', D],
  ['wildcard CORS origin accepted', 'src/config.ts', "if (o === '*'", "if (false && o === '*'", D],
];

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const originals = new Map();
const restoreAll = () => { for (const [f, b] of originals) fs.writeFileSync(f, b); };
process.on('SIGINT', () => { restoreAll(); process.exit(130); }); process.on('exit', restoreAll);
const run = (files) => { const r = spawnSync('npx', ['tsx', '--test', '--test-concurrency=1', ...files], { cwd: pkg, encoding: 'utf-8', timeout: 280000, shell: process.platform === 'win32' }); return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || ''), timedOut: r.error && r.error.code === 'ETIMEDOUT' }; };

const only = process.argv[2] ? new RegExp(process.argv[2], 'i') : null;
console.log('baseline ...'); const base = run([...new Set(MUTANTS.flatMap((m) => m[4]))]);
if (!base.ok) { console.log('BASELINE FAILS\n' + base.out.split('\n').filter((l) => /^not ok|^# (pass|fail)/.test(l)).join('\n')); process.exit(2); }
console.log('baseline green\n');
let killed = 0; const survived = [], skipped = [];
for (const [name, rel, find, repl, tests] of MUTANTS) {
  if (only && !only.test(name)) continue;
  const file = path.join(pkg, rel); if (!originals.has(file)) originals.set(file, fs.readFileSync(file));
  const orig = originals.get(file).toString('utf-8'); const n = orig.split(find).length - 1;
  if (n !== 1) { skipped.push(`${name} (matched ${n}x in ${rel})`); console.log(`SKIP     ${name} [matched ${n}x]`); continue; }
  fs.writeFileSync(file, orig.replace(find, () => repl));
  let res; try { res = run(tests); } finally { fs.writeFileSync(file, originals.get(file)); }
  if (sha(fs.readFileSync(file)) !== sha(originals.get(file))) { console.log('RESTORE FAILED ' + rel); process.exit(3); }
  if (!res.ok) { killed++; const why = (res.out.split('\n').find((l) => /^not ok/.test(l)) || (res.timedOut ? 'timeout' : 'failed/compile error')).replace(/^not ok \d+ - /, '').slice(0, 80); console.log(`KILLED   ${name}\n         by: ${why}`); }
  else { survived.push(name); console.log(`SURVIVED ${name}   <-- NOT PROTECTED BY ANY TEST`); }
}
const total = killed + survived.length;
console.log(`\nmutants evaluated: ${total} | killed ${killed} | survived ${survived.length} | skipped ${skipped.length}`);
if (survived.length) console.log('survivors:\n  - ' + survived.join('\n  - '));
if (skipped.length) console.log('skipped (pattern drift):\n  - ' + skipped.join('\n  - '));
process.exit(survived.length || skipped.length ? 1 : 0);
