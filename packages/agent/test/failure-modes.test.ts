// Every way a request can go wrong must yield a NON-PASS result with the right code and exit code.
// Real local servers misbehave on purpose; nothing is mocked at the fetch layer except where stated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { runExecution, runExitCode } from '../src/run';
import { classifyFetchError } from '../src/http';
import { TARGET_TOKEN, ctx, ep, json, startServer } from './helpers';

const notPass = (r: Awaited<ReturnType<typeof runExecution>>) => assert.notEqual(r.verdict, 'PASS');

test('timeout: a server that never answers => TIMEOUT, exit 3, not PASS', async () => {
  const s = await startServer(() => { /* hang */ });
  try {
    const t0 = Date.now();
    const r = await runExecution(ep(), ctx(s.url, { timeoutMs: 300 }));
    assert.ok(Date.now() - t0 < 2000, 'must not hang past the timeout');
    assert.equal(r.operational_error?.code, 'TIMEOUT');
    assert.equal(r.verdict, 'OPERATIONAL_ERROR');
    assert.equal(r.exit_code, 3);
    assert.equal(r.http.status, null);
    assert.equal(r.bopla.outcome, 'NOT_RUN', 'no response => BOPLA was never run, not "clean"');
  } finally { await s.close(); }
});

test('timeout also covers a body that stalls after the headers', async () => {
  const s = await startServer((_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"id":'); /* never ends */ });
  try {
    const r = await runExecution(ep(), ctx(s.url, { timeoutMs: 300 }));
    assert.equal(r.operational_error?.code, 'TIMEOUT');
    assert.equal(r.exit_code, 3);
  } finally { await s.close(); }
});

test('connection refused => CONNECTION_REFUSED, exit 3', async () => {
  const s = await startServer(() => {}); const url = s.url; await s.close();
  const r = await runExecution(ep(), ctx(url));
  assert.equal(r.operational_error?.code, 'CONNECTION_REFUSED');
  assert.equal(r.exit_code, 3); notPass(r);
});

test('connection reset mid-response => CONNECTION_RESET (or equivalent), exit 3', async () => {
  const srv = createServer((sock) => { sock.once('data', () => { sock.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 500\r\n\r\n{"id"'); setTimeout(() => sock.destroy(), 20); }); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as any).port;
  try {
    const r = await runExecution(ep(), ctx(`http://127.0.0.1:${port}`));
    assert.ok(['CONNECTION_RESET', 'NETWORK_ERROR'].includes(r.operational_error?.code ?? ''), String(r.operational_error?.code));
    assert.equal(r.exit_code, 3); notPass(r);
  } finally { srv.close(); }
});

test('DNS failure => DNS_FAILURE, exit 3', async () => {
  const r = await runExecution(ep(), ctx('http://no-such-host.invalid:8089'));
  assert.equal(r.operational_error?.code, 'DNS_FAILURE');
  assert.equal(r.exit_code, 3);
});

test('oversized body (streamed, no content-length) => BODY_TOO_LARGE and nothing evaluated', async () => {
  const s = await startServer((_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"id":1,"pad":"' + 'a'.repeat(10_000)); res.end('"}'); });
  try {
    const r = await runExecution(ep(), ctx(s.url, { maxBodyBytes: 1024 }));
    assert.equal(r.operational_error?.code, 'BODY_TOO_LARGE');
    assert.equal(r.exit_code, 3);
    assert.deepEqual(r.bopla.observations, []);
  } finally { await s.close(); }
});

test('oversized body declared via content-length is rejected without reading it', async () => {
  const s = await startServer((_q, res) => { res.writeHead(200, { 'content-type': 'application/json', 'content-length': '999999' }); res.end('{"id":1}'); });
  try {
    const r = await runExecution(ep(), ctx(s.url, { maxBodyBytes: 1024 }));
    assert.ok(['BODY_TOO_LARGE', 'CONNECTION_RESET', 'NETWORK_ERROR'].includes(r.operational_error?.code ?? ''));
    assert.equal(r.exit_code, 3);
  } finally { await s.close(); }
});

test('invalid JSON on a 2xx JSON response => INVALID_JSON, exit 3, never PASS', async () => {
  const s = await startServer((_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"id": 1, '); });
  try {
    const r = await runExecution(ep(), ctx(s.url));
    assert.equal(r.operational_error?.code, 'INVALID_JSON');
    assert.equal(r.bopla.outcome, 'OPERATIONAL_ERROR');
    assert.equal(r.exit_code, 3); notPass(r);
  } finally { await s.close(); }
});

test('401 when 200 expected => AUTH_FAILED (credentials problem is NOT a clean authorization result), exit 3', async () => {
  const s = await startServer((_q, res) => json(res, 401, { error: 'unauthorized' }));
  try {
    const r = await runExecution(ep(), ctx(s.url));
    assert.equal(r.operational_error?.code, 'AUTH_FAILED');
    assert.equal(r.exit_code, 3); notPass(r);
  } finally { await s.close(); }
});

test('401 is NOT treated as a confirmed denial when 403 was expected', async () => {
  const s = await startServer((_q, res) => json(res, 401, { error: 'unauthorized' }));
  try {
    const r = await runExecution(ep({ expected_status: 403, denial_scope: 'FUNCTION', policy_key: null }), ctx(s.url));
    assert.notEqual(r.status_result, 'BFLA_DENIAL_CONFIRMED');
    notPass(r);
  } finally { await s.close(); }
});

test('5xx => HTTP_SERVER_ERROR, frozen exit code 1, never PASS', async () => {
  const s = await startServer((_q, res) => json(res, 503, { error: 'down' }));
  try {
    const r = await runExecution(ep(), ctx(s.url));
    assert.equal(r.operational_error?.code, 'HTTP_SERVER_ERROR');
    assert.equal(r.exit_code, 1); notPass(r);
  } finally { await s.close(); }
});

test('redirects are NOT followed and the token is not forwarded', async () => {
  const sink = await startServer((_q, res) => json(res, 200, { id: 1 }));
  const s = await startServer((_q, res) => { res.writeHead(302, { location: sink.url + '/stolen' }); res.end(); });
  try {
    const r = await runExecution(ep({ expected_status: 200 }), ctx(s.url));
    assert.equal(sink.requests.length, 0, 'redirect target must never be contacted');
    assert.equal(r.http.status, 302);
    notPass(r);
  } finally { await s.close(); await sink.close(); }
});

test('200 with a non-JSON content type is not evaluated and not silently passed', async () => {
  const s = await startServer((_q, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>login</html>'); });
  try {
    const r = await runExecution(ep(), ctx(s.url));
    assert.equal(r.verdict, 'NOT_EVALUATED');
    assert.equal(r.bopla.outcome, 'NOT_ELIGIBLE');
  } finally { await s.close(); }
});

test('204 No Content is excluded (frozen rule) => NOT_EVALUATED', async () => {
  const s = await startServer((_q, res) => { res.writeHead(204); res.end(); });
  try { assert.equal((await runExecution(ep({ expected_status: 204 }), ctx(s.url))).bopla.outcome, 'NOT_ELIGIBLE'); } finally { await s.close(); }
});

test('2xx JSON response with NO policy configured => NOT_CONFIGURED / NOT_EVALUATED (never PASS)', async () => {
  const s = await startServer((_q, res) => json(res, 200, { id: 1, secret: 'x' }));
  try {
    const r = await runExecution(ep({ policy_key: 'does-not-exist' }), ctx(s.url));
    assert.equal(r.bopla.outcome, 'NOT_CONFIGURED');
    assert.equal(r.verdict, 'NOT_EVALUATED');
  } finally { await s.close(); }
});

test('unsupported structures surface as operational errors, not PASS', async () => {
  for (const [name, body, code] of [
    ['root array', [1, 2], 'UNSUPPORTED_STRUCTURE'],
    ['nested array', { a: [[1]] }, 'SHAPE_MISMATCH_ERROR'],
    ['mixed array', { a: [1, 'x'] }, 'MalformedPayloadException'],
    ['dotted key', { 'a.b': 1 }, 'UNSUPPORTED_STRUCTURE'],
  ] as const) {
    const s = await startServer((_q, res) => json(res, 200, body));
    try {
      const r = await runExecution(ep(), ctx(s.url));
      assert.equal(r.operational_error?.code, code, name);
      assert.equal(r.exit_code, 3, name); notPass(r);
    } finally { await s.close(); }
  }
});

test('breach AND operational problem: a confirmed finding outranks the error', async () => {
  const s = await startServer((_q, res) => json(res, 200, { id: 1, secret: 'topsecretvalue' }));
  try {
    const r = await runExecution(ep(), ctx(s.url));
    assert.equal(r.verdict, 'CONFIRMED_BOPLA');
    assert.equal(r.exit_code, 1);
    assert.deepEqual(r.bopla.breaches, ['secret']);
  } finally { await s.close(); }
});

test('the bearer token is sent to the target and only as an Authorization header', async () => {
  const s = await startServer((_q, res) => json(res, 200, { id: 1 }));
  try {
    await runExecution(ep(), ctx(s.url));
    assert.equal(s.requests[0]!.headers.authorization, `Bearer ${TARGET_TOKEN}`);
    assert.ok(!s.requests[0]!.url.includes(TARGET_TOKEN));
  } finally { await s.close(); }
});

test('runExitCode: precedence 3 > 1 > 0; drift alone is 0 unless --fail-on-drift', async () => {
  const mk = (verdict: string, exit_code: number) => ({ verdict, exit_code, bopla: { drift_state: verdict === 'DRIFT' ? 'ALERT_DRIFT' : 'NO_DRIFT' } }) as any;
  assert.equal(runExitCode([mk('PASS', 0)]), 0);
  assert.equal(runExitCode([mk('PASS', 0), mk('CONFIRMED_BOPLA', 1)]), 1);
  assert.equal(runExitCode([mk('CONFIRMED_BOPLA', 1), mk('OPERATIONAL_ERROR', 3)]), 3);
  assert.equal(runExitCode([mk('DRIFT', 0)]), 0);
  assert.equal(runExitCode([mk('DRIFT', 0)], true), 1);
});

test('classifyFetchError maps wrapped undici errors by walking the cause chain', () => {
  const wrap = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code }) });
  assert.equal(classifyFetchError(wrap('ECONNREFUSED')), 'CONNECTION_REFUSED');
  assert.equal(classifyFetchError(wrap('ECONNRESET')), 'CONNECTION_RESET');
  assert.equal(classifyFetchError(wrap('ENOTFOUND')), 'DNS_FAILURE');
  assert.equal(classifyFetchError(Object.assign(new Error('t'), { name: 'TimeoutError' })), 'TIMEOUT');
  assert.equal(classifyFetchError(new Error('???')), 'NETWORK_ERROR');
});
