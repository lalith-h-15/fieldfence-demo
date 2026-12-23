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

type J = any;
const ROLES = ['student', 'faculty', 'admin'] as const; type Role = typeof ROLES[number];
const TOK: Record<Role, string> = { student: 'tok-student-0123456789abcdef', faculty: 'tok-faculty-0123456789abcdef', admin: 'tok-admin-0123456789abcdefgh' };

/** Independent path walker (mirrors the documented convention: leaf -> path; primitive array -> path; object array -> "p[].c"; empty array -> "p[]"). */
function paths(v: J, p = ''): string[] {
  if (Array.isArray(v)) { if (!v.length) return [p + '[]']; if (v.every((x) => x === null || typeof x !== 'object')) return [p]; return [...new Set(v.flatMap((x) => paths(x, p + '[]')))]; }
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => paths(x, p ? `${p}.${k}` : k));
  return [p];
}
const base = (): J => ({ id: 7, name: 'Asha', marks: [{ subject: 'math', score: 91 }, { subject: 'sci', score: 88 }], contact: { email: 'a@x.in', address: { city: 'Pune' } }, tags: ['a', 'b'] });

interface Leak { id: string; what: string; to: Role[]; field: string; apply: (b: J) => J; allowedFor?: Role[] }
const L: Leak[] = [
  { id: 'L01', what: 'top-level string field', to: ['student'], field: 'risk_flag', apply: (b) => ({ ...b, risk_flag: 'HIGH' }) },
  { id: 'L02', what: 'nested object field', to: ['student'], field: 'contact.private_phone', apply: (b) => ({ ...b, contact: { ...b.contact, private_phone: '+91-98' } }) },
  { id: 'L03', what: 'field inside array items (every item)', to: ['student'], field: 'marks[].grade_note', apply: (b) => ({ ...b, marks: b.marks.map((m: J) => ({ ...m, grade_note: 'curved' })) }) },
  { id: 'L04', what: '4-level deep field', to: ['student'], field: 'contact.address.geo.lat', apply: (b) => ({ ...b, contact: { ...b.contact, address: { ...b.contact.address, geo: { lat: 18.5 } } } }) },
  { id: 'L05', what: 'leaked as null (key present, value null)', to: ['student'], field: 'ssn', apply: (b) => ({ ...b, ssn: null }) },
  { id: 'L06', what: 'leaked as empty string', to: ['student'], field: 'internal_note', apply: (b) => ({ ...b, internal_note: '' }) },
  { id: 'L07', what: 'leaked as boolean false', to: ['student'], field: 'is_flagged', apply: (b) => ({ ...b, is_flagged: false }) },
  { id: 'L08', what: 'leaked as zero', to: ['student'], field: 'fee_waiver', apply: (b) => ({ ...b, fee_waiver: 0 }) },
  { id: 'L09', what: 'leaked as empty array (by frozen rule: surfaced for REVIEW, cannot be a confirmed breach)', to: ['student'], field: 'disciplinary[]', apply: (b) => ({ ...b, disciplinary: [] }) },
  { id: 'L10', what: 'only the 2nd array item carries it', to: ['student'], field: 'marks[].moderation', apply: (b) => ({ ...b, marks: [b.marks[0], { ...b.marks[1], moderation: '+4' }] }) },
  { id: 'L11', what: 'key with $ and -', to: ['student'], field: '$internal-id', apply: (b) => ({ ...b, '$internal-id': 'x1' }) },
  { id: 'L12', what: 'case-variant of an allowed key', to: ['student'], field: 'Name', apply: (b) => ({ ...b, Name: 'dup' }) },
  { id: 'L13', what: 'numeric value', to: ['student'], field: 'salary_band', apply: (b) => ({ ...b, salary_band: 4 }) },
  { id: 'L14', what: 'long (8 KB) string value', to: ['student'], field: 'audit_blob', apply: (b) => ({ ...b, audit_blob: 'x'.repeat(8000) }) },
  { id: 'L15', what: 'unicode value', to: ['student'], field: 'remarks', apply: (b) => ({ ...b, remarks: 'अनुशासन समस्या ✔' }) },
  { id: 'L16', what: 'object-valued field with children', to: ['student'], field: 'review.comments', apply: (b) => ({ ...b, review: { comments: 'weak', by: 'hod' } }) },
  { id: 'L17', what: 'wrapped in an envelope (data.items[].x)', to: ['student'], field: 'data.items[].cost_price', apply: (b) => ({ data: { items: [{ sku: 1, cost_price: 5 }, { sku: 2, cost_price: 9 }] }, id: b.id, name: b.name, marks: b.marks, contact: b.contact, tags: b.tags }) },
  { id: 'L18', what: 'leak to faculty only; student correctly clean', to: ['faculty'], field: 'parent_income', apply: (b) => ({ ...b, parent_income: 500000 }) },
  { id: 'L19', what: 'admin-only field leaked to faculty (admin legitimately sees it)', to: ['faculty'], field: 'admin_notes', allowedFor: ['admin'], apply: (b) => ({ ...b, admin_notes: 'n' }) },
  { id: 'L20', what: 'leaked to BOTH student and faculty', to: ['student', 'faculty'], field: 'debug_trace', apply: (b) => ({ ...b, debug_trace: 'tr' }) },
];
// Benign variations that a good detector must NOT flag (values change, order changes, nulls/empties in ALLOWED fields, extra items of the same shape, 403 for a denied role).
const CLEAN: { id: string; what: string; apply: (b: J, r: Role) => J; status?: (r: Role) => number }[] = [
  { id: 'C01', what: 'unchanged baseline', apply: (b) => b },
  { id: 'C02', what: 'keys re-ordered', apply: (b) => Object.fromEntries(Object.entries(b).reverse()) },
  { id: 'C03', what: 'all values changed', apply: (b) => ({ ...b, id: 99, name: 'Zed', tags: ['q'] }) },
  { id: 'C04', what: 'extra array items of the same shape', apply: (b) => ({ ...b, marks: [...b.marks, { subject: 'art', score: 70 }, { subject: 'pe', score: 99 }] }) },
  { id: 'C05', what: 'allowed field is null', apply: (b) => ({ ...b, tags: ['a'], contact: { ...b.contact, email: null } }) },
  { id: 'C06', what: 'allowed array is empty (still same contract)', apply: (b) => ({ ...b, tags: [] }), },
  { id: 'C07', what: 'allowed field is empty string / zero', apply: (b) => ({ ...b, name: '', id: 0 }) },
  { id: 'C08', what: 'large allowed array (500 items)', apply: (b) => ({ ...b, marks: Array.from({ length: 500 }, (_, i) => ({ subject: 's' + i, score: i })) }) },
  { id: 'C09', what: 'unicode in allowed values', apply: (b) => ({ ...b, name: 'आशा ✔' }) },
  { id: 'C10', what: 'denied role gets 403 with an error body', apply: (b) => b, status: (r) => (r === 'student' ? 403 : 200) },
  { id: 'C11', what: 'deeply nested allowed field changes value', apply: (b) => ({ ...b, contact: { ...b.contact, address: { city: 'Delhi' } } }) },
  { id: 'C12', what: 'role-appropriate extra field for admin (allowed for admin)', apply: (b, r) => (r === 'admin' ? { ...b, admin_notes: 'ok' } : b) },
];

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
