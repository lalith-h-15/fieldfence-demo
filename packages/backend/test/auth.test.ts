import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createAgent } from '../src/bootstrap';
import { generateAgentToken, parseAgentToken, RateLimiter, sha256 } from '../src/security';
import { ADMIN_PASS, BREACH, CLEAN, buildSubmission, count, get, login, post, startBackend, submit } from './fixtures';
import type { TestBackend } from './fixtures';

let b: TestBackend;
before(async () => { b = await startBackend(); });
after(async () => { await b.stop(); });

test('agent API: missing / malformed / wrong-secret / unknown-id tokens all get the SAME 401 body', async () => {
  const sub = await buildSubmission('auth-1', CLEAN);
  const parsed = parseAgentToken(b.agent.token)!;
  const cases = [undefined, 'Bearer', 'Bearer nope', `Bearer ffa.${parsed.agentId}.${'A'.repeat(43)}`, `Bearer ffa.ag_000000000000.${parsed.secret}`, b.agent.token /* no "Bearer " */];
  const bodies = new Set<string>();
  for (const h of cases) {
    const r = await post(b.url, '/api/agent/v1/runs', sub, h === undefined ? {} : { authorization: h });
    assert.equal(r.status, 401, String(h)); bodies.add(JSON.stringify(r.body));
  }
  assert.equal(bodies.size, 1, 'responses must not reveal whether the id exists');
  assert.equal(count(b.db, 'runs'), 0);
});

test('agent token: only a hash is stored; the raw token and secret appear in no table', () => {
  const secret = parseAgentToken(b.agent.token)!.secret;
  for (const t of ['agents', 'runs', 'executions', 'findings', 'events', 'sessions', 'users']) {
    const dump = JSON.stringify(b.db.prepare(`SELECT * FROM ${t}`).all());
    assert.ok(!dump.includes(secret) && !dump.includes(b.agent.token), `secret found in ${t}`);
  }
  const row = b.db.prepare('SELECT token_hash FROM agents WHERE id = ?').get(b.agent.agentId) as { token_hash: string };
  assert.equal(row.token_hash, sha256(secret));
});

test('tokens are 256-bit random and unique', () => {
  const s = new Set(Array.from({ length: 200 }, () => generateAgentToken().token));
  assert.equal(s.size, 200);
  const t = generateAgentToken(); assert.ok(parseAgentToken(t.token)); assert.equal(parseAgentToken(t.token)!.secret.length, 43);
});

test('revocation: a revoked agent is rejected immediately, and its earlier data is kept', async () => {
  const a = createAgent(b.db, 'to-revoke', 'test');
  const sub = await buildSubmission('revoke-1', CLEAN);
  assert.equal((await submit(b, sub, {}, a.token)).status, 201);
  const s = await login(b);
  const rv = await post(b.url, `/api/v1/agents/${a.agentId}/revoke`, {}, s.headers); assert.equal(rv.status, 200);
  const after = await submit(b, await buildSubmission('revoke-2', CLEAN), {}, a.token);
  assert.equal(after.status, 401);
  assert.equal(count(b.db, 'runs') >= 1, true);
  assert.equal((b.db.prepare('SELECT COUNT(*) n FROM runs WHERE agent_id = ?').get(a.agentId) as { n: number }).n, 1);
  assert.equal((await post(b.url, `/api/v1/agents/${a.agentId}/revoke`, {}, s.headers)).status, 404, 'revoking twice is a 404, not a silent success');
});

test('SEPARATION: an agent token cannot call dashboard APIs; a dashboard session cannot submit runs', async () => {
  for (const p of ['/api/v1/overview', '/api/v1/findings', '/api/v1/agents', '/api/v1/events', '/api/v1/system']) {
    const r = await get(b.url, p, { authorization: `Bearer ${b.agent.token}` });
    assert.equal(r.status, 401, p);
  }
  const s = await login(b);
  const r = await post(b.url, '/api/agent/v1/runs', await buildSubmission('sep-1', CLEAN), { cookie: s.cookie });
  assert.equal(r.status, 401);
  assert.equal((await get(b.url, '/api/agent/v1/ping', { cookie: s.cookie })).status, 401);
});

test('dashboard API requires a session for every route', async () => {
  for (const p of ['/overview', '/findings', '/findings/1', '/executions', '/executions/ex_000000000000000000000000', '/runs', '/targets', '/agents', '/system', '/events']) {
    assert.equal((await get(b.url, '/api/v1' + p)).status, 401, p);
  }
  assert.equal((await post(b.url, '/api/v1/agents', { name: 'sneaky-agent' }, { 'x-fieldfence-csrf': '1' })).status, 401);
  assert.equal((await get(b.url, '/api/v1/auth/me')).status, 401);
});

test('login: wrong password / unknown user give an identical 401; success sets an HttpOnly SameSite=Strict cookie', async () => {
  const bad1 = await post(b.url, '/api/v1/auth/login', { username: 'admin', password: 'wrong-password-123' }, { 'x-fieldfence-csrf': '1' });
  const bad2 = await post(b.url, '/api/v1/auth/login', { username: 'nobody', password: 'wrong-password-123' }, { 'x-fieldfence-csrf': '1' });
  assert.equal(bad1.status, 401); assert.deepEqual(bad1.body, bad2.body);
  const ok = await post(b.url, '/api/v1/auth/login', { username: 'admin', password: ADMIN_PASS }, { 'x-fieldfence-csrf': '1' });
  assert.equal(ok.status, 200);
  const c = ok.headers.get('set-cookie')!;
  assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/); assert.match(c, /Path=\//); assert.ok(!c.includes('Secure'), 'plain-HTTP test server must not set Secure');
  assert.ok(!JSON.stringify(ok.body).includes(ADMIN_PASS));
});

test('password is stored as a bcrypt hash, sessions as a SHA-256 hash of the cookie', async () => {
  const s = await login(b);
  const u = b.db.prepare('SELECT password_hash FROM users').get() as { password_hash: string };
  assert.match(u.password_hash, /^\$2[aby]\$\d\d\$/); assert.ok(!u.password_hash.includes(ADMIN_PASS));
  const raw = s.cookie.split('=')[1]!;
  assert.ok(!JSON.stringify(b.db.prepare('SELECT * FROM sessions').all()).includes(raw));
  assert.ok(b.db.prepare('SELECT 1 FROM sessions WHERE id_hash = ?').get(sha256(raw)));
});

test('login is rate limited per username (5 failures) and then even the right password is refused', async () => {
  const bb = await startBackend();
  try {
    let last = 0;
    for (let i = 0; i < 7; i++) last = (await post(bb.url, '/api/v1/auth/login', { username: 'admin', password: 'definitely-wrong-' + i }, { 'x-fieldfence-csrf': '1' })).status;
    assert.equal(last, 429);
    assert.equal((await post(bb.url, '/api/v1/auth/login', { username: 'admin', password: ADMIN_PASS }, { 'x-fieldfence-csrf': '1' })).status, 429);
  } finally { await bb.stop(); }
});

test('logout invalidates the session server-side (a stolen cookie stops working)', async () => {
  const s = await login(b);
  assert.equal((await get(b.url, '/api/v1/overview', s.headers)).status, 200);
  assert.equal((await post(b.url, '/api/v1/auth/logout', {}, s.headers)).status, 200);
  assert.equal((await get(b.url, '/api/v1/overview', s.headers)).status, 401);
});

test('expired sessions are rejected', async () => {
  const s = await login(b);
  b.db.prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
  assert.equal((await get(b.url, '/api/v1/overview', s.headers)).status, 401);
});

test('CSRF: state-changing dashboard requests need the custom header and a trusted Origin', async () => {
  const s = await login(b);
  assert.equal((await post(b.url, '/api/v1/agents', { name: 'csrf-agent-1' }, { cookie: s.cookie })).status, 403);
  assert.equal((await post(b.url, '/api/v1/agents', { name: 'csrf-agent-1' }, { ...s.headers, origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(b.url, '/api/v1/agents', { name: 'csrf-agent-1' }, { ...s.headers, origin: b.url })).status, 201);
});

test('creating an agent returns the token ONCE; it is never returned again', async () => {
  const s = await login(b);
  const c = await post(b.url, '/api/v1/agents', { name: 'one-time-agent' }, s.headers);
  assert.equal(c.status, 201); assert.ok(parseAgentToken(c.body.token)); assert.match(c.body.notice, /not be shown again/);
  const list = JSON.stringify((await get(b.url, '/api/v1/agents', s.headers)).body);
  assert.ok(!list.includes(c.body.token) && !list.includes(parseAgentToken(c.body.token)!.secret) && !list.includes('token_hash'));
  assert.equal((await submit(b, await buildSubmission('one-time-1', CLEAN), {}, c.body.token)).status, 201, 'the issued token works');
  assert.equal((await post(b.url, '/api/v1/agents', { name: 'one-time-agent' }, s.headers)).status, 409, 'duplicate active names are refused');
  assert.equal((await post(b.url, '/api/v1/agents', { name: '<script>' }, s.headers)).status, 400);
});

test('CORS: only configured origins are echoed; credentials are never allowed for others', async () => {
  const bb = await startBackend({ env: { FIELDFENCE_ALLOWED_ORIGINS: 'http://192.168.1.50:5173' } });
  try {
    const ok = await fetch(bb.url + '/healthz', { headers: { origin: 'http://192.168.1.50:5173' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://192.168.1.50:5173'); assert.equal(ok.headers.get('access-control-allow-credentials'), 'true');
    const evil = await fetch(bb.url + '/healthz', { headers: { origin: 'http://evil.example' } });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    const pre = await fetch(bb.url + '/api/v1/agents', { method: 'OPTIONS', headers: { origin: 'http://192.168.1.50:5173', 'access-control-request-method': 'POST' } });
    assert.equal(pre.status, 204);
    const preEvil = await fetch(bb.url + '/api/v1/agents', { method: 'OPTIONS', headers: { origin: 'http://evil.example' } });
    assert.equal(preEvil.headers.get('access-control-allow-origin'), null);
  } finally { await bb.stop(); }
});

test('security headers are present and errors never leak stack traces or paths', async () => {
  const r = await fetch(b.url + '/api/v1/nope');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.match(r.headers.get('content-security-policy')!, /default-src 'self'/);
  const txt = await r.text(); assert.ok(!/node_modules|\/home\/|at .*\(.*:\d+:\d+\)/.test(txt), txt);
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('SQL injection attempts in filters are treated as data', async () => {
  const s = await login(b);
  await submit(b, await buildSubmission('sqli-1', BREACH));
  for (const evil of ["' OR 1=1 --", "%'; DROP TABLE findings; --", '\\']) {
    const r = await get(b.url, `/api/v1/findings?q=${encodeURIComponent(evil)}&sort=${encodeURIComponent(evil)}&identity=${encodeURIComponent(evil)}`, s.headers);
    assert.equal(r.status, 200); assert.equal(r.body.items.length, 0);
  }
  assert.ok(count(b.db, 'findings') > 0);
});

test('RateLimiter: window expires; keys are independent', () => {
  let t = 0; const rl = new RateLimiter(2, 1000, () => t);
  assert.ok(rl.hit('a')); assert.ok(rl.hit('a')); assert.ok(!rl.hit('a')); assert.ok(rl.hit('b'));
  t = 1500; assert.ok(rl.hit('a'));
});

test('failed agent-auth attempts are rate limited per IP', async () => {
  const bb = await startBackend();
  try {
    let last = 0; for (let i = 0; i < 40; i++) last = (await get(bb.url, '/api/agent/v1/ping', { authorization: 'Bearer ffa.ag_000000000000.' + 'A'.repeat(43) })).status;
    assert.equal(last, 429);
  } finally { await bb.stop(); }
});
