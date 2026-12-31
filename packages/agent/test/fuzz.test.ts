// FUZZ — hostile and random response bodies fed to the real runExecution (via a stubbed fetch).
// Properties, for EVERY body: (1) it never throws or hangs, (2) the result is a valid ExecutionResult, (3) no response VALUE ever appears in the
// result (only property paths do), (4) a body that is not parseable / not an object is never reported as PASS.
// Random cases use a seeded generator so any failure is reproducible from the printed seed. This is robustness testing of the agent path,
// not a claim about the frozen engine's coverage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExecutionResultSchema } from '@fieldfence/contract';
import { runExecution } from '../src/run';
import { ctx, ep } from './helpers';

const SEED = Number(process.env.FUZZ_SEED ?? 20261231);
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const stub = (bytes: Uint8Array, status = 200, ct = 'application/json'): typeof fetch =>
  (async () => new Response(bytes as unknown as BodyInit, { status, headers: { 'content-type': ct } })) as unknown as typeof fetch;
const enc = (s: string) => new TextEncoder().encode(s);

async function check(label: string, bytes: Uint8Array, opts: { status?: number; ct?: string; notPass?: boolean; maxBody?: number; policy?: { allow: string[]; deny: string[] } } = {}) {
  const t0 = Date.now();
  let r;
  try { r = await runExecution(ep(), ctx('http://127.0.0.1:1', { fetchImpl: stub(bytes, opts.status, opts.ct), maxBodyBytes: opts.maxBody ?? 16 * 1024 * 1024, ...(opts.policy ? { policies: { p: opts.policy } } : {}) })); }
  catch (e) { assert.fail(`${label}: runExecution THREW ${(e as Error).name}: ${(e as Error).message}`); }
  assert.ok(Date.now() - t0 < 5000, `${label}: took ${Date.now() - t0} ms`);
  const parsed = ExecutionResultSchema.safeParse(r);
  assert.ok(parsed.success, `${label}: result is not a valid ExecutionResult: ${parsed.success ? '' : JSON.stringify(parsed.error.issues[0])}`);
  assert.ok(!JSON.stringify(r).includes('CANARY_'), `${label}: a response VALUE leaked into the result`);
  if (opts.notPass) assert.notEqual(r.verdict, 'PASS', `${label}: unusable body reported as PASS`);
  return r;
}

const nest = (depth: number, leaf: string) => '{"a":'.repeat(depth) + leaf + '}'.repeat(depth);

test('FUZZ — hand-built hostile bodies never crash, hang, leak values or pass', async () => {
  const hostile: [string, Uint8Array, boolean][] = [
    ['empty body', enc(''), true], ['whitespace', enc('   \n'), true], ['null', enc('null'), true], ['string root', enc('"CANARY_x"'), true], ['number root', enc('42'), true],
    ['array root', enc('[{"id":"CANARY_a"}]'), true], ['empty array root', enc('[]'), true], ['truncated', enc('{"id":"CANARY_a","na'), true], ['NaN', enc('{"id":NaN}'), true],
    ['trailing comma', enc('{"id":1,}'), true], ['single quotes', enc("{'id':'CANARY_a'}"), true], ['BOM', new Uint8Array([0xef, 0xbb, 0xbf, ...enc('{"id":"CANARY_a"}')]), false],
    ['invalid UTF-8', new Uint8Array([0x7b, 0x22, 0x69, 0x64, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d]), true], ['lone surrogate escape', enc('{"id":"\\ud800CANARY_a"}'), false],
    ['NUL bytes', new Uint8Array([0x7b, 0x00, 0x7d]), true],
    ['__proto__ key', enc('{"__proto__":{"polluted":"CANARY_a"},"id":1}'), false], ['constructor key', enc('{"constructor":{"prototype":{"x":"CANARY_a"}}}'), false],
    ['duplicate keys', enc('{"id":"CANARY_a","id":"CANARY_b","secret":"CANARY_c","secret":"CANARY_d"}'), false],
    ['key looks like a path', enc('{"a.b[]":"CANARY_a","a":{"b":"CANARY_b"},"[]":1,".":2,"":3}'), false],
    ['huge number', enc('{"id":1e999,"n":-1e999,"big":123456789012345678901234567890}'), false],
    ['very long key', enc(`{"${'k'.repeat(200000)}":"CANARY_a"}`), false], ['very long value', enc(`{"id":"CANARY_${'v'.repeat(3_000_000)}"}`), false],
    ['100k-element array of objects', enc(`{"items":[${Array.from({ length: 100000 }, () => '{"x":"CANARY_a"}').join(',')}]}`), false],
    ['100k-element array of scalars', enc(`{"items":[${Array.from({ length: 100000 }, (_, i) => i).join(',')}]}`), false],
    ['100k keys', enc(`{${Array.from({ length: 100000 }, (_, i) => `"k${i}":"CANARY_${i}"`).join(',')}}`), false],
    ['depth 50', enc(nest(50, '"CANARY_a"')), false], ['depth 1000', enc(nest(1000, '"CANARY_a"')), false],
    ['depth 5000', enc(nest(5000, '"CANARY_a"')), false], ['depth 50000', enc(nest(50000, '"CANARY_a"')), false], ['depth 500000', enc(nest(500000, '"CANARY_a"')), false],
    ['nested arrays depth 20000', enc('{"a":' + '['.repeat(20000) + '"CANARY_a"' + ']'.repeat(20000) + '}'), false],
    ['unicode keys/values', enc('{"名前":"CANARY_日本","emoji😀":"CANARY_😀","\\u0000":"CANARY_z"}'), false],
  ];
  for (const [label, bytes, notPass] of hostile) await check(label, bytes, { notPass });
});

test('FUZZ — wrong status / content-type combinations with hostile bodies', async () => {
  for (const status of [200, 201, 204, 301, 400, 401, 403, 404, 500, 503]) for (const ct of ['application/json', 'text/html', 'application/vnd.api+json', 'application/json; charset=utf-16', 'text/plain', '']) {
    await check(`status ${status} ct "${ct}"`, enc('{"id":1,"secret":"CANARY_a","x":[{"y":"CANARY_b"}]}'), { status, ct });
  }
});

test('FUZZ — an oversized body is discarded, not parsed', async () => {
  const r = await check('oversize', enc(`{"id":"CANARY_${'x'.repeat(50000)}"}`), { maxBody: 1024 });
  assert.equal(r.operational_error?.code, 'BODY_TOO_LARGE'); assert.notEqual(r.verdict, 'PASS');
});

test(`FUZZ — 3000 seeded random JSON bodies (seed ${SEED}; override with FUZZ_SEED)`, async () => {
  const rand = rng(SEED); let n = 0;
  const KEYS = ['id', 'name', 'secret', 'a', 'b', 'items', 'data', 'x.y', 'a[]', '$id', 'Name', '', '__proto__', 'constructor', 'toString', 'é', '0', 'très long '.repeat(20)];
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
  const val = (d: number): unknown => {
    const t = rand();
    if (d > 6 || t < 0.35) return `CANARY_${n++}_${Math.floor(rand() * 1e9)}`;
    if (t < 0.45) return Math.floor(rand() * 1e6) * (rand() < 0.5 ? -1 : 1);
    if (t < 0.52) return rand() < 0.5; if (t < 0.58) return null; if (t < 0.62) return [];
    if (t < 0.78) return Array.from({ length: Math.floor(rand() * 5) }, () => val(d + 1));
    const o: Record<string, unknown> = {}; for (let i = Math.floor(rand() * 6); i > 0; i--) Object.defineProperty(o, pick(KEYS), { value: val(d + 1), enumerable: true, writable: true, configurable: true });
    return o;
  };
  for (let i = 0; i < 3000; i++) {
    const body = rand() < 0.9 ? { id: 1, name: 'x', ...(val(0) as object) } : val(0);
    let text = JSON.stringify(body);
    if (rand() < 0.1) text = text.slice(0, Math.floor(rand() * text.length)); // corrupt some
    await check(`random #${i} seed ${SEED}`, enc(text));
  }
});

test('FUZZ regressions — each bug the fuzzer found now fails CLOSED (operational error, never PASS, no crash)', async () => {
  const cases: [string, string][] = [
    ['stack-overflow nesting (was: RangeError crashed the run)', nest(5000, '"CANARY_a"')],
    ['200 000-character key (was: result violated the contract, so the backend would reject the whole upload)', `{"${'k'.repeat(200000)}":"CANARY_a"}`],
    ['empty-string key (was: result violated the contract)', '{"":"CANARY_a","id":1}'],
    ['100 000 distinct fields (was: more observations than the contract allows)', `{${Array.from({ length: 100000 }, (_, i) => `"k${i}":"CANARY_${i}"`).join(',')}}`],
    ['6 000 distinct new fields (observations fit, but evidence would exceed the contract cap of 5 000)', `{${Array.from({ length: 6000 }, (_, i) => `"k${i}":"CANARY_${i}"`).join(',')}}`],
  ];
  for (const [label, text] of cases) {
    const r = await check(label, enc(text));
    assert.equal(r.operational_error?.code, 'UNSUPPORTED_STRUCTURE', label);
    assert.notEqual(r.verdict, 'PASS', label); assert.equal(r.bopla.outcome, 'OPERATIONAL_ERROR', label); assert.deepEqual(r.evidence, [], label);
  }
});

test('FUZZ regression — more ALLOWED fields than the contract can carry (no evidence, so only the observation cap catches it)', async () => {
  const n = 25000; const names = Array.from({ length: n }, (_, i) => `k${i}`);
  const r = await check('25 000 allowed fields', enc(`{${names.map((k) => `"${k}":1`).join(',')}}`), { policy: { allow: names, deny: [] } });
  assert.equal(r.operational_error?.code, 'UNSUPPORTED_STRUCTURE'); assert.notEqual(r.verdict, 'PASS'); assert.equal(r.bopla.outcome, 'OPERATIONAL_ERROR');
});
