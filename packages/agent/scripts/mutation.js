#!/usr/bin/env node
'use strict';
// Mutation harness. For each mutant: apply a one-line source change, run the targeted tests, and require
// that they FAIL (mutant "killed"). A surviving mutant means a behaviour is not actually protected by a test.
// The original file is ALWAYS restored (byte-for-byte, hash-verified), even on crash/Ctrl-C.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const pkg = path.join(__dirname, '..');
const U = ['../contract/test/verdict.test.ts', 'test/ids-config.test.ts', 'test/classify.test.ts', 'test/failure-modes.test.ts', 'test/evidence.test.ts', 'test/submit.test.ts'];
const E = ['test/e2e-cli.test.ts'], R = ['test/review-init.test.ts'], F = ['test/fuzz.test.ts'];

const MUTANTS = [
  // ---- hostile-response guards (fuzz) + custom policy key + flag-only sensitive names
  ['fuzz: engine exceptions (stack overflow) not contained', 'src/run.ts', "try { ev = evaluateResponse({ response, rolePolicy: policy, universe }); } catch { ev = null; }", "ev = evaluateResponse({ response, rolePolicy: policy, universe });", F],
  ['fuzz: unrepresentable property names not failed closed', 'src/run.ts', "} else if (unrepresentablePath(ev)) {", "} else if (false) {", F],
  ['fuzz: empty property name accepted', 'src/run.ts', "const bad = (p: string) => p.length < 1 || p.length > MAX_PATH;", "const bad = (p: string) => p.length > MAX_PATH;", F],
  ['fuzz: over-long property name accepted', 'src/run.ts', "const bad = (p: string) => p.length < 1 || p.length > MAX_PATH;", "const bad = (p: string) => p.length < 1;", F],
  ['fuzz: observation-count cap removed', 'src/run.ts', "if (ev.decisions.length > MAX_OBSERVATIONS || ev.containers.length > MAX_CONTAINERS) return true;", "", F],
  ['fuzz: evidence-count cap removed', 'src/run.ts', "if (!evidenceOk || evidence.length > MAX_EVIDENCE) {", "if (!evidenceOk) {", F],
  ['fuzz: container-count cap removed', 'src/run.ts', "|| ev.containers.length > MAX_CONTAINERS) return true;", ") return true;", F, 'an input with >5000 containers but <=5000 evidence needs a policy denying thousands of distinct paths; in practice the evidence cap fires first'],
  ['custom key: policy_key sent even for the default key', 'src/run.ts', "...(policyKey !== null && policyKey !== `${ep.identity}|${ep.path}` ? { policy_key: policyKey } : {})", "...(policyKey !== null ? { policy_key: policyKey } : {})", R],
  ['custom key: policy_key never sent', 'src/run.ts', "...(policyKey !== null && policyKey !== `${ep.identity}|${ep.path}` ? { policy_key: policyKey } : {})", "", R],
  ['init: sensitive-name warning dropped', 'src/init.ts', "if (flagged.length) sensitive[k] = flagged;", "", R],
  // ---- review decisions applied to the policy / init drafting
  ['review: ALLOW does not lift an existing deny', 'src/policy.ts', "allow.add(p); deny.delete(p);", "allow.add(p);", R],
  ['review: BLOCK does not remove the allow', 'src/policy.ts', "deny.add(p); allow.delete(p);", "deny.add(p);", R],
  ['review: overrides fetch follows redirects (token forwarded)', 'src/policy.ts', "redirect: 'manual', signal: AbortSignal.timeout(timeoutMs)", "redirect: 'follow', signal: AbortSignal.timeout(timeoutMs)", R],
  ['review: overrides fetch failure ignored (fail open)', 'src/policy.ts', "} catch { throw new ReviewSyncError('could not reach the backend to fetch review decisions'); }", "} catch { return { revision: 1, generated_at: '', decision_count: 0, rules: {} } as never; }", R],
  ['review: non-200 overrides response ignored (fail open)', 'src/policy.ts', "if (res.status !== 200) throw new ReviewSyncError(", "if (false) throw new ReviewSyncError(", R],
  ['no request timeout', 'src/http.ts', 'const signal = AbortSignal.timeout(o.timeoutMs);', 'const signal = new AbortController().signal;', U],
  ['follow redirects (token would be forwarded)', 'src/http.ts', "redirect: 'manual',\n      signal,", "redirect: 'follow',\n      signal,", U],
  ['no streamed body cap', 'src/http.ts', 'if (total > o.maxBodyBytes) {', 'if (false) {', U],
  ['no declared content-length cap', 'src/http.ts', 'declared > o.maxBodyBytes', 'declared > Number.MAX_SAFE_INTEGER', U],
  ['transport/operational error ignored in verdict', '../contract/src/index.ts', "if (r.operational_error) return 'OPERATIONAL_ERROR';", "if (false) return 'OPERATIONAL_ERROR';", U],
  ['confirmed breach demoted out of verdict', '../contract/src/index.ts', "if (r.bopla.breaches.length > 0) return 'CONFIRMED_BOPLA';", "if (false) return 'CONFIRMED_BOPLA';", U],
  ['drift promoted to a security verdict', '../contract/src/index.ts', "if (r.bopla.drift_state === 'ALERT_DRIFT') return 'DRIFT';", "if (r.bopla.drift_state === 'ALERT_DRIFT') return 'CONFIRMED_BOPLA';", U],
  ['BFLA violation lost from verdict', '../contract/src/index.ts', "if (r.status_result === 'BFLA_VIOLATION') return 'BFLA_VIOLATION';", "if (false) return 'BFLA_VIOLATION';", U],
  ['uncheckable 2xx reported as PASS', '../contract/src/index.ts', "s < 300) return 'NOT_EVALUATED';", "s < 300) return 'PASS';", U],
  ['401 no longer an operational error', 'src/run.ts', "if (out.status === 401 && ep.expected_status !== 401) opCode = 'AUTH_FAILED';", '', U],
  // EQUIVALENT: classifyStatus() already returns exit 1 for every 5xx and the run takes the max of both paths,
  // so changing only this redundant branch cannot alter behaviour. Reported, but not counted as a test gap.
  ['5xx exits 0 (redundant branch)', 'src/run.ts', "opCode === 'HTTP_SERVER_ERROR' ? 1 :", "opCode === 'HTTP_SERVER_ERROR' ? 0 :", U, 'equivalent: classify.ts also yields exit 1 for 5xx'],
  ['drift always fails build (ignores default)', 'src/run.ts', 'if (failOnDrift && results.some(', 'if (results.some(', U],
  ['--fail-on-drift ignored', 'src/run.ts', 'if (failOnDrift && results.some(', 'if (false && results.some(', U],
  ['allowed property emitted as evidence', 'src/run.ts', "d.decision === 'ALERT_BREACH' || d.decision === 'ALERT_DRIFT')).map((d) => leafEvidence", "d.decision === 'ALERT_BREACH' || d.decision === 'ALERT_DRIFT' || d.decision === 'PASS_ALLOWED')).map((d) => leafEvidence", U],
  ['BOLA violation mislabelled as denial', 'src/classify.ts', "return is2xx ? 'BOLA_VIOLATION' : 'BOLA_INCONCLUSIVE';", "return is2xx ? 'BOLA_DENIAL_CONFIRMED' : 'BOLA_INCONCLUSIVE';", U],
  ['raw values placed in evidence preview', 'src/evidence.ts', 'preview: k.preview ? mask(values) : null,', 'preview: JSON.stringify(values),', U],
  ['preview unmasked when enabled', 'src/evidence.ts', "(first.slice(0, 2) + '…').slice(0, 10)", 'first', U],
  ['plain SHA-256 instead of keyed HMAC', 'src/canonical.ts', "createHmac('sha256', key).update(data).digest('hex')", "createHash('sha256').update(data).digest('hex')", U],
  ['execution_id ignores run_id', 'src/ids.ts', 'canonicalJson({ run, key })', 'canonicalJson({ key })', U],
  ['execution_key ignores path', 'src/ids.ts', "canonicalJson({ ...k, method: 'GET', engine: ENGINE_REVISION })", "canonicalJson({ ...k, path: '', method: 'GET', engine: ENGINE_REVISION })", U],
  ['same-origin backend allowed', 'src/config.ts', 'if (new URL(c.backend.url).origin === new URL(c.target.base_url).origin) {', 'if (false) {', U],
  ['backend retried on 401 (kind lost)', 'src/submit.ts', 'if (res.status === 401 || res.status === 403) throw', 'if (false) throw', U],
  ['no retry on 503', 'src/submit.ts', "const RETRYABLE = (s: number) => s === 408 || s === 429 || (s >= 500 && s <= 599);", 'const RETRYABLE = (s: number) => false;', U],
  ['idempotency key dropped', 'src/submit.ts', ", 'idempotency-key': checked.data.run.run_id", '', U],
  ['target token leaked to backend header', 'src/submit.ts', ", 'idempotency-key': checked.data.run.run_id", ", 'idempotency-key': checked.data.run.run_id, 'x-debug': process.env.TARGET_TOKEN_S101 ?? ''", E],
  ['submit skips contract validation', 'src/submit.ts', 'if (!checked.success) throw', 'if (false) throw', U],
  ['--submit prerequisites checked after the run', 'src/cli.ts', "if (v.submit && (!backend || !agentToken || agentToken.length < 16)) {", 'if (false) {', E],
  ['CLI usage error exits 3 instead of 2', 'src/cli.ts', 'process.exitCode = 2;\n  } else', 'process.exitCode = 3;\n  } else', E],
  ['submission failure exits 0', 'src/cli.ts', 'printSummary(sub, emit); return 4; }', 'printSummary(sub, emit); return 0; }', E],
];

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const originals = new Map();
function restoreAll() { for (const [f, b] of originals) fs.writeFileSync(f, b); }
process.on('SIGINT', () => { restoreAll(); process.exit(130); });
process.on('exit', restoreAll);

function runTests(files) {
  const r = spawnSync('npx', ['tsx', '--test', '--test-concurrency=1', ...files], { cwd: pkg, encoding: 'utf-8', timeout: 240000, shell: process.platform === 'win32' });
  return { ok: r.status === 0, timedOut: r.error && r.error.code === 'ETIMEDOUT', out: (r.stdout || '') + (r.stderr || '') };
}

console.log('baseline (unmutated) ...');
const base = runTests([...U, ...E]);
if (!base.ok) { console.log('BASELINE FAILS - fix tests before mutating.\n' + base.out.split('\n').filter((l) => /^not ok|^# (pass|fail)/.test(l)).join('\n')); process.exit(2); }
console.log('baseline green.\n');

let killed = 0; const survived = []; const equivalent = []; const skipped = [];
for (const [name, rel, find, repl, tests, equivNote] of MUTANTS) {
  const file = path.join(pkg, rel);
  if (!originals.has(file)) originals.set(file, fs.readFileSync(file));
  const orig = originals.get(file).toString('utf-8');
  const n = orig.split(find).length - 1;
  if (n !== 1) { skipped.push(`${name} (pattern matched ${n}x in ${rel})`); console.log(`SKIP     ${name}  [pattern matched ${n}x]`); continue; }
  fs.writeFileSync(file, orig.replace(find, () => repl));
  let res;
  try { res = runTests(tests); } finally { fs.writeFileSync(file, originals.get(file)); }
  if (sha(fs.readFileSync(file)) !== sha(originals.get(file))) { console.log('RESTORE FAILED for ' + rel); process.exit(3); }
  if (!res.ok) { killed++; const why = (res.out.split('\n').find((l) => /^not ok/.test(l)) || (res.timedOut ? 'timeout (hang)' : 'failed')).replace(/^not ok \d+ - /, '').slice(0, 90); console.log(`KILLED   ${name}\n         by: ${why}`); }
  else if (equivNote) { equivalent.push(name); console.log(`EQUIV    ${name}\n         (${equivNote})`); }
  else { survived.push(name); console.log(`SURVIVED ${name}   <-- NOT PROTECTED BY ANY TEST`); }
}
const total = MUTANTS.length - skipped.length;
console.log(`\nmutants: ${total} evaluated | killed ${killed} | survived ${survived.length} | equivalent ${equivalent.length} | skipped ${skipped.length}`);
if (equivalent.length) console.log(`kill ratio over non-equivalent mutants: ${killed}/${total - equivalent.length}`);
if (survived.length) console.log('survivors:\n  - ' + survived.join('\n  - '));
if (skipped.length) console.log('skipped:\n  - ' + skipped.join('\n  - '));
process.exit(survived.length || skipped.length ? 1 : 0);
