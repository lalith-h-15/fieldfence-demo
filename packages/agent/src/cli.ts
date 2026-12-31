#!/usr/bin/env -S npx tsx
// fieldfence-agent: run | benchmark. Exit codes follow the frozen set (0 clean, 1 findings, 3 operational),
// plus 2 for usage/config errors (the frozen spec leaves 2 undefined) and 4 for a failed submission.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { ConfigError, loadConfig, resolveTargetTokens, validateConfigObject } from './config';
import { resolveEvidenceKey } from './evidence';
import type { EvidenceKey } from './evidence';
import { defaultRunLabel } from './ids';
import { runAll, runExitCode, summarize } from './run';
import { runBenchmark } from './benchmark';
import { SubmitError, submitRun } from './submit';
import { draftPolicy } from './init';
import { fetchOverrides, readOverridesFile, ReviewSyncError } from './policy';
import { existsSync, mkdirSync } from 'node:fs';
import type { RunSubmission } from '@fieldfence/contract';

const HELP = `fieldfence-agent <command> [options]

Commands
  init        call the API as each role and DRAFT agent.config.json + policy.json for review
  run         execute every endpoint in a config against the target API
  benchmark   replay the frozen manifest (62 executions) against a v1 and a v2 benchmark-mode target

Options (run)
  --config <file>          agent config (required)
  --run-label <text>       reproducible label; same config + label => identical run/execution ids
  --out <file>             write the full result JSON here
  --json                   print the result JSON to stdout (summary goes to stderr)
  --submit                 POST the run to the central backend (needs backend{} in config + FIELDFENCE_AGENT_TOKEN)
  --fail-on-drift          exit 1 when UNREVIEWED drift is found (default: drift is reported, exit 0)
  --apply-reviews          before running, fetch the reviewers' Allow/Block decisions from the backend and apply them to the policy (fails closed: exit 3 if they cannot be fetched)
  --policy-overrides <f>   apply an exported decisions file (policy as code; same format as GET /api/v1/reviews/export)
  --evidence-preview       include masked 2-char previews in evidence (default: none)
  --target-env-file <f>    load TARGET API tokens from this env file
  --agent-env-file <f>     load AGENT/backend + evidence secrets from this env file (kept separate on purpose)

Options (init)
  --base-url <origin>      target API origin, e.g. http://127.0.0.1:4100
  --identity <name=ENV>    repeatable: a role name and the NAME of the env var holding its token (put the least-privileged role first)
  --path <path>            repeatable: an endpoint path to observe (or --paths-file <file>, one path per line)
  --out-dir <dir>          where to write agent.config.json + policy.json (default ./fieldfence-draft; never overwrites)

Options (benchmark)
  --target-v1 <url> --target-v2 <url>   benchmark-mode targets (required)
  --submit --backend-url <url>          also POST the benchmark run to the backend (needs FIELDFENCE_AGENT_TOKEN)
  --policy <file>          policy file (default demo/policy.json)   --manifest <file>   --out <file>   --run-label <text>
Exit codes: 0 clean | 1 findings | 2 usage/config | 3 operational error (incomplete) | 4 submission failed`;

const log = (s: string) => process.stderr.write(s + '\n');

function loadEnvFiles(...files: (string | undefined)[]): void {
  for (const f of files) if (f) { try { process.loadEnvFile(f); } catch { throw new ConfigError(`cannot read env file ${f}`); } }
}

function printSummary(sub: RunSubmission, out: (s: string) => void): void {
  for (const r of sub.results) {
    const flag = r.verdict === 'PASS' ? '  ' : r.verdict === 'DRIFT' || r.verdict === 'NOT_EVALUATED' ? '~ ' : '! ';
    out(`${flag}${r.verdict.padEnd(23)} ${r.identity.padEnd(10)} GET ${r.path.padEnd(32)} http=${String(r.http.status ?? '-').padEnd(4)} ${r.status_result}/${r.bola_result}` +
      (r.bopla.breaches.length ? `  BREACH: ${r.bopla.breaches.join(', ')}` : '') +
      (r.bopla.drift.length ? `  DRIFT: ${r.bopla.drift.join(', ')}` : '') +
      (r.operational_error ? `  [${r.operational_error.code}]` : ''));
  }
  const s = summarize(sub.results);
  out(`\nrun ${sub.run.run_id} (label "${sub.run.run_label}")  ` + Object.entries(s).filter(([, n]) => n > 0).map(([k, n]) => `${k}=${n}`).join('  '));
}


type Parsed = Record<string, string | boolean | string[] | undefined>;
async function runInit(v: Parsed): Promise<number> {
  const baseUrl = v['base-url'] as string | undefined;
  const idSpecs = (v.identity as string[] | undefined) ?? [];
  const paths = [...((v.path as string[] | undefined) ?? [])];
  if (v['paths-file']) { try { paths.push(...readFileSync(v['paths-file'] as string, 'utf-8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))); } catch { throw new ConfigError('cannot read --paths-file'); } }
  if (!baseUrl || idSpecs.length < 1 || !paths.length) throw new ConfigError('init needs --base-url, at least one --identity name=ENV_VAR and at least one --path');
  const identities = idSpecs.map((spec) => {
    const m = /^([A-Za-z0-9_-]{1,60})=([A-Z][A-Z0-9_]{1,80})$/.exec(spec);
    if (!m) throw new ConfigError(`--identity must look like role=ENV_VAR_NAME (got "${spec}"); the token itself is read from that environment variable`);
    const token = process.env[m[2]!];
    if (!token || token.length < 16) throw new ConfigError(`environment variable ${m[2]} is missing or shorter than 16 characters`);
    return { name: m[1]!, tokenEnv: m[2]!, token };
  });
  if (new Set(identities.map((i) => i.name)).size !== identities.length) throw new ConfigError('duplicate --identity name');
  const outDir = (v['out-dir'] as string | undefined) ?? 'fieldfence-draft';
  const cfgFile = join(outDir, 'agent.config.json'); const polFile = join(outDir, 'policy.json');
  if (existsSync(cfgFile) || existsSync(polFile)) throw new ConfigError(`${outDir} already contains a draft; init never overwrites (choose another --out-dir or delete it)`);
  const res = await draftPolicy({ baseUrl, identities, paths, timeoutMs: 5000, maxBodyBytes: 1024 * 1024 });
  validateConfigObject(res.config); // the draft must itself be a valid config
  mkdirSync(outDir, { recursive: true });
  writeFileSync(cfgFile, JSON.stringify(res.config, null, 2) + '\n', { flag: 'wx' });
  writeFileSync(polFile, JSON.stringify(res.policy, null, 2) + '\n', { flag: 'wx' });
  const rules = Object.keys(res.policy.rules).length;
  process.stdout.write(`DRAFT written: ${cfgFile}, ${polFile}  (${rules} role/endpoint rules, ${(res.config.endpoints as unknown[]).length} endpoints)\n`);
  for (const [k, ps] of Object.entries(res.policy._draft.needs_review)) process.stdout.write(`  needs review  ${k}: ${ps.join(', ')}\n`);
  for (const [k, fs] of Object.entries(res.policy._draft.sensitive_allowed)) process.stdout.write(`  sensitive-looking name, drafted ALLOWED  ${k}: ${fs.map((f) => `${f.path} (${f.word})`).join(', ')}\n`);
  for (const w of res.warnings) process.stdout.write(`  WARNING  ${w}\n`);
  process.stdout.write('This is a draft: observation is not authorization. Review it, commit it, then run: fieldfence-agent run --config ' + cfgFile + '\n');
  return 0;
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') { process.stdout.write(HELP + '\n'); return cmd ? 0 : 2; }
  if (cmd !== 'run' && cmd !== 'benchmark' && cmd !== 'init') throw new ConfigError(`unknown command "${cmd}"`);

  const { values: v } = parseArgs({
    args: rest, strict: true, allowPositionals: false,
    options: {
      config: { type: 'string' }, 'run-label': { type: 'string' }, out: { type: 'string' }, json: { type: 'boolean' },
      submit: { type: 'boolean' }, 'fail-on-drift': { type: 'boolean' }, 'evidence-preview': { type: 'boolean' },
      'target-env-file': { type: 'string' }, 'agent-env-file': { type: 'string' },
      'target-v1': { type: 'string' }, 'target-v2': { type: 'string' }, policy: { type: 'string' }, manifest: { type: 'string' },
      'timeout-ms': { type: 'string' }, 'backend-url': { type: 'string' },
      'apply-reviews': { type: 'boolean' }, 'policy-overrides': { type: 'string' },
      'base-url': { type: 'string' }, identity: { type: 'string', multiple: true }, path: { type: 'string', multiple: true }, 'paths-file': { type: 'string' }, 'out-dir': { type: 'string' },
    },
  });
  loadEnvFiles(v['target-env-file'], v['agent-env-file']);
  if (cmd === 'init') return runInit(v);
  const runLabel = v['run-label'] ?? defaultRunLabel(new Date());
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(runLabel)) throw new ConfigError('--run-label may contain only letters, digits and _ . : - (max 80)');
  const emit = (s: string) => (v.json ? log(s) : process.stdout.write(s + '\n'));

  let sub: RunSubmission;
  let exit: number;
  let evidenceKey: EvidenceKey;

  if (cmd === 'run') {
    if (!v.config) throw new ConfigError('--config is required');
    let loaded = loadConfig(v.config);
    if (v['apply-reviews'] || v['policy-overrides']) {
      let overrides;
      if (v['policy-overrides']) overrides = readOverridesFile(v['policy-overrides']);
      else {
        const b0 = loaded.config.backend; const t0 = b0 ? process.env[b0.agent_token_env] : undefined;
        if (!b0 || !t0 || t0.length < 16) throw new ConfigError('--apply-reviews needs backend{} in the config and a FIELDFENCE_AGENT_TOKEN of at least 16 characters');
        overrides = await fetchOverrides(b0.url, t0, b0.timeout_ms);
      }
      loaded = loadConfig(v.config, { overrides });
      log(`applied ${loaded.overridesApplied} reviewer decision(s) to the policy` + (loaded.overridesUnknownKeys.length ? `; ignored decisions for unconfigured policy keys: ${loaded.overridesUnknownKeys.join(', ')}` : ''));
    }
    const tokens = resolveTargetTokens(loaded.config, process.env);
    evidenceKey = resolveEvidenceKey(process.env, loaded.config.evidence.key_env, !!v['evidence-preview']);
    // Fail on config problems BEFORE any network I/O: validate --submit prerequisites now, not after the run.
    const backend = loaded.config.backend;
    const agentToken = backend ? process.env[backend.agent_token_env] : undefined;
    if (v.submit && (!backend || !agentToken || agentToken.length < 16)) {
      throw new ConfigError('--submit needs backend{} in the config and a FIELDFENCE_AGENT_TOKEN of at least 16 characters');
    }
    if (evidenceKey.ephemeral) log('note: no evidence key configured; using an ephemeral key (fingerprints will not be comparable across runs)');
    sub = await runAll(loaded, { runLabel, tokens, evidenceKey });
    exit = runExitCode(sub.results, !!v['fail-on-drift']);

    if (v.submit) {
      const b = backend!;
      if (v.out) writeFileSync(v.out, JSON.stringify(sub, null, 2) + '\n');
      try {
        const rc = await submitRun(sub, { backendUrl: b.url, agentToken: agentToken!, timeoutMs: b.timeout_ms });
        log(`submitted run ${sub.run.run_id} to backend (HTTP ${rc.status}, attempts=${rc.attempts})`);
      } catch (e) {
        if (e instanceof SubmitError) { log(`SUBMISSION FAILED (${e.kind}): ${e.message}`); printSummary(sub, emit); return 4; }
        throw e;
      }
    }
  } else {
    if (!v['target-v1'] || !v['target-v2']) throw new ConfigError('benchmark needs --target-v1 and --target-v2');
    const policyFile = v.policy ?? join(__dirname, '..', '..', '..', 'demo', 'policy.json');
    const policies = (JSON.parse((await import('node:fs')).readFileSync(policyFile, 'utf-8')) as { rules: Record<string, never> }).rules;
    const tokens: Record<string, string> = {};
    for (const id of ['s101', 'faculty_a', 'faculty_b', 'admin1']) {
      const t = process.env[`TARGET_TOKEN_${id.toUpperCase()}`];
      if (!t || t.length < 16) throw new ConfigError(`missing TARGET_TOKEN_${id.toUpperCase()}`);
      tokens[id] = t;
    }
    evidenceKey = resolveEvidenceKey(process.env, 'FIELDFENCE_EVIDENCE_KEY', false);
    const { submission, report } = await runBenchmark({
      manifestPath: v.manifest, policies, targets: { v1: v['target-v1'], v2: v['target-v2'] }, tokens, evidenceKey,
      runLabel, timeoutMs: v['timeout-ms'] ? Number(v['timeout-ms']) : undefined,
    });
    sub = submission;
    const m = report.metrics;
    emit(`benchmark: ${report.fully_matched}/${report.total} executions matched the frozen manifest; ${report.property_records_checked} property records checked`);
    emit(`metrics: TP=${m.tp} FP=${m.fp} FN=${m.fn} TN=${m.tn} drift=${m.drift} excluded=${m.excluded}  precision=${m.precision} recall=${m.recall} f1=${m.f1}`);
    for (const x of [...report.mismatches, ...report.whole_response_mismatches]) emit(`  MISMATCH ${x}`);
    exit = report.mismatches.length || report.whole_response_mismatches.length ? 1 : 0;
    if (sub.results.some((r) => r.exit_code === 3)) exit = 3;
    if (v.submit) {
      const tok = process.env.FIELDFENCE_AGENT_TOKEN;
      if (!v['backend-url'] || !tok || tok.length < 16) throw new ConfigError('benchmark --submit needs --backend-url and FIELDFENCE_AGENT_TOKEN');
      if (v.out) writeFileSync(v.out, JSON.stringify(sub, null, 2) + '\n');
      try {
        const rc = await submitRun(sub, { backendUrl: v['backend-url'], agentToken: tok, timeoutMs: 15000 });
        log(`submitted benchmark run ${sub.run.run_id} to backend (HTTP ${rc.status}, attempts=${rc.attempts})`);
      } catch (e) {
        if (e instanceof SubmitError) { log(`SUBMISSION FAILED (${e.kind}): ${e.message}`); return 4; }
        throw e;
      }
    }
  }

  if (v.out) writeFileSync(v.out, JSON.stringify(sub, null, 2) + '\n');
  if (v.json) process.stdout.write(JSON.stringify(sub, null, 2) + '\n');
  if (cmd === 'run') printSummary(sub, emit);
  return exit;
}

main().then((c) => { process.exitCode = c; }, (e: unknown) => {
  if (e instanceof ReviewSyncError) { log('error: ' + e.message + ' (not running with a stale policy)'); process.exitCode = 3; return; }
  if (e instanceof ConfigError || (e as NodeJS.ErrnoException)?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || (e as NodeJS.ErrnoException)?.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    log('error: ' + (e as Error).message + '\n\n' + HELP); process.exitCode = 2;
  } else { log('internal error: ' + (e instanceof Error ? e.message : 'unknown')); process.exitCode = 3; }
});
