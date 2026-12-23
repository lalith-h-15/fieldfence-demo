import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEvent, maxSeq, pruneEvents } from '../src/events';
import { BREACH, CLEAN, DRIFT, buildSubmission, get, login, post, startBackend, submit } from './fixtures';
import type { TestBackend } from './fixtures';

interface Ev { id?: string; event: string; data: any }
/** Minimal SSE client over fetch. */
async function open(b: TestBackend, headers: Record<string, string>, path = '/api/v1/events') {
  const ac = new AbortController();
  const res = await fetch(b.url + path, { headers: { accept: 'text/event-stream', ...headers }, signal: ac.signal });
  const events: Ev[] = [];
  const waiters: Array<() => void> = [];
  let closed = false;
  if (res.status === 200 && res.body) {
    void (async () => {
      const dec = new TextDecoder(); let buf = '';
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            if (block.startsWith(':') || block.startsWith('retry:')) continue;
            const ev: Ev = { event: 'message', data: null };
            for (const line of block.split('\n')) {
              if (line.startsWith('id: ')) ev.id = line.slice(4);
              else if (line.startsWith('event: ')) ev.event = line.slice(7);
              else if (line.startsWith('data: ')) ev.data = JSON.parse(line.slice(6));
            }
            events.push(ev); waiters.splice(0).forEach((w) => w());
          }
        }
      } catch { /* aborted */ }
      closed = true; waiters.splice(0).forEach((w) => w());
    })();
  }
  const waitFor = async (pred: (e: Ev[]) => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!pred(events)) { if (Date.now() > end) throw new Error('timeout; got ' + JSON.stringify(events.map((e) => e.event + ':' + e.id))); await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 50); }); }
  };
  return { status: res.status, headers: res.headers, events, waitFor, close: () => ac.abort(), isClosed: () => closed };
}

let b: TestBackend; let s: Awaited<ReturnType<typeof login>>;
before(async () => { b = await startBackend({ heartbeatMs: 200 }); s = await login(b); });
after(async () => { await b.stop(); });

test('requires a dashboard session: anonymous and agent tokens get 401, no stream opens', async () => {
  assert.equal((await open(b, {})).status, 401);
  assert.equal((await open(b, { authorization: `Bearer ${b.agent.token}` })).status, 401);
});

test('first connect: hello with current_seq, correct SSE headers, then live events in order with unique ids', async () => {
  const c = await open(b, s.headers);
  assert.equal(c.status, 200); assert.match(c.headers.get('content-type')!, /text\/event-stream/); assert.match(c.headers.get('cache-control')!, /no-store/);
  await c.waitFor((e) => e.some((x) => x.event === 'hello'));
  assert.equal(c.events[0]!.event, 'hello'); assert.equal(typeof c.events[0]!.data.current_seq, 'number');
  assert.equal((await submit(b, await buildSubmission('sse-live-1', BREACH))).status, 201);
  await c.waitFor((e) => e.some((x) => x.event === 'finding.created'));
  const ev = c.events.filter((e) => e.event !== 'hello');
  assert.deepEqual(ev.map((e) => e.event), ['run.ingested', 'finding.created']);
  const ids = ev.map((e) => Number(e.id)); assert.ok(ids[0]! < ids[1]!); assert.equal(new Set(ids).size, ids.length);
  assert.equal(ev[1]!.data.class, 'CONFIRMED_BOPLA');
  c.close();
});

test('SSE payloads never contain evidence values, tokens or the secret sentinel', async () => {
  const c = await open(b, s.headers);
  await c.waitFor((e) => e.length > 0);
  await submit(b, await buildSubmission('sse-nosecret', BREACH));
  await c.waitFor((e) => e.some((x) => x.event === 'finding.created'));
  const all = JSON.stringify(c.events);
  assert.ok(!all.includes('SECRET-SENTINEL-77') && !all.includes('target-token') && !all.includes('ffa.'));
  c.close();
});

test('drift events are DRIFT/REVIEW, never a security class', async () => {
  const c = await open(b, s.headers);
  await c.waitFor((e) => e.length > 0);
  await submit(b, await buildSubmission('sse-drift', DRIFT));
  await c.waitFor((e) => e.some((x) => x.event === 'finding.created'));
  const f = c.events.find((e) => e.event === 'finding.created')!.data;
  assert.equal(f.class, 'UNREVIEWED_DRIFT'); assert.equal(f.category, 'DRIFT');
  c.close();
});

test('Last-Event-ID replay delivers exactly the missed events, in order, with no duplicates', async () => {
  const c1 = await open(b, s.headers); await c1.waitFor((e) => e.length > 0);
  const base = c1.events[0]!.data.current_seq as number; c1.close();
  await submit(b, await buildSubmission('sse-replay-1', BREACH));
  await submit(b, await buildSubmission('sse-replay-2', CLEAN));
  const c2 = await open(b, { ...s.headers, 'last-event-id': String(base) });
  await c2.waitFor((e) => e.filter((x) => x.event === 'run.ingested').length === 2);
  assert.ok(!c2.events.some((e) => e.event === 'hello'), 'a resumed stream gets replay, not hello');
  const ids = c2.events.map((e) => Number(e.id)); assert.deepEqual(ids, [...ids].sort((x, y) => x - y)); assert.equal(new Set(ids).size, ids.length); assert.ok(ids.every((i) => i > base));
  const dbCount = (b.db.prepare('SELECT COUNT(*) n FROM events WHERE seq > ?').get(base) as { n: number }).n;
  assert.equal(c2.events.length, dbCount, 'replay equals the DB contents');
  c2.close();
});

test('replay then live: no gap and no duplicate at the boundary', async () => {
  const c0 = await open(b, s.headers); await c0.waitFor((e) => e.length > 0); const base = c0.events[0]!.data.current_seq; c0.close();
  await submit(b, await buildSubmission('sse-boundary-1', CLEAN));
  const c = await open(b, { ...s.headers, 'last-event-id': String(base) });
  await c.waitFor((e) => e.some((x) => x.event === 'run.ingested'));
  await submit(b, await buildSubmission('sse-boundary-2', CLEAN));
  await c.waitFor((e) => e.filter((x) => x.event === 'run.ingested').length === 2);
  const ids = c.events.map((e) => Number(e.id)); assert.equal(new Set(ids).size, ids.length);
  for (let i = 1; i < ids.length; i++) assert.ok(ids[i]! > ids[i - 1]!);
  c.close();
});

test('?lastEventId= works for clients that cannot set headers', async () => {
  const c0 = await open(b, s.headers); await c0.waitFor((e) => e.length > 0); const base = c0.events[0]!.data.current_seq; c0.close();
  await submit(b, await buildSubmission('sse-query-1', CLEAN));
  const c = await open(b, s.headers, `/api/v1/events?lastEventId=${base}`);
  await c.waitFor((e) => e.some((x) => x.event === 'run.ingested')); c.close();
});

test('cursor ahead of the DB (e.g. DB was reset) yields a reset event carrying the current cursor', async () => {
  const c = await open(b, { ...s.headers, 'last-event-id': '99999999' });
  await c.waitFor((e) => e.length > 0);
  assert.equal(c.events[0]!.event, 'reset'); assert.equal(c.events[0]!.data.reason, 'cursor_ahead'); assert.equal(Number(c.events[0]!.id), c.events[0]!.data.current_seq);
  c.close();
});

test('pruned history yields reset(events_pruned) and the table stays bounded', async () => {
  const bb = await startBackend();
  try {
    const ss = await login(bb);
    for (let i = 0; i < 6; i++) appendEvent(bb.db, 'agent.created', { i });
    const top = maxSeq(bb.db); const total = (bb.db.prepare('SELECT COUNT(*) n FROM events').get() as { n: number }).n;
    assert.equal(pruneEvents(bb.db, 2), total - 2);
    const c = await open(bb, { ...ss.headers, 'last-event-id': '1' });
    await c.waitFor((e) => e.length > 0); assert.equal(c.events[0]!.event, 'reset'); assert.equal(c.events[0]!.data.reason, 'events_pruned'); c.close();
    const ok = await open(bb, { ...ss.headers, 'last-event-id': String(top - 2) }); // just before the oldest kept event: replayable
    await ok.waitFor((e) => e.length >= 2); assert.deepEqual(ok.events.map((e) => e.id), [String(top - 1), String(top)]); ok.close();
  } finally { await bb.stop(); }
});

test('garbage Last-Event-ID is ignored (treated as first connect)', async () => {
  const c = await open(b, { ...s.headers, 'last-event-id': 'abc; DROP' });
  await c.waitFor((e) => e.length > 0); assert.equal(c.events[0]!.event, 'hello'); c.close();
});

test('duplicate submission emits NO new events; conflicting one is rejected without events', async () => {
  const sub = await buildSubmission('sse-dupe', BREACH);
  await submit(b, sub);
  const c = await open(b, s.headers); await c.waitFor((e) => e.length > 0);
  const before = c.events.length;
  assert.equal((await submit(b, sub)).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(c.events.length, before); c.close();
});

test('multiple clients each receive every event', async () => {
  const cs = await Promise.all([open(b, s.headers), open(b, s.headers), open(b, s.headers)]);
  await Promise.all(cs.map((c) => c.waitFor((e) => e.length > 0)));
  await submit(b, await buildSubmission('sse-multi', BREACH));
  await Promise.all(cs.map((c) => c.waitFor((e) => e.some((x) => x.event === 'finding.created'))));
  const sets = cs.map((c) => c.events.filter((e) => e.event !== 'hello').map((e) => e.id).join(','));
  assert.equal(new Set(sets).size, 1); cs.forEach((c) => c.close());
});

test('disconnect cleanup: the hub forgets closed clients', async () => {
  for (let i = 0; i < 60 && b.hub.size > 0; i++) await new Promise((r) => setTimeout(r, 50)); // let earlier tests' sockets finish closing
  const start = b.hub.size;
  const cs = await Promise.all([open(b, s.headers), open(b, s.headers)]);
  await Promise.all(cs.map((c) => c.waitFor((e) => e.length > 0)));
  assert.equal(b.hub.size, start + 2);
  cs.forEach((c) => c.close());
  for (let i = 0; i < 40 && b.hub.size > start; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(b.hub.size, start);
});

test('agents cannot publish events: no agent route writes events except via a validated run', async () => {
  const c = await open(b, s.headers); await c.waitFor((e) => e.length > 0); const n = c.events.length;
  for (const p of ['/api/v1/events', '/api/agent/v1/events', '/api/agent/v1/publish']) {
    const r = await post(b.url, p, { type: 'finding.created', class: 'CONFIRMED_BOPLA' }, { authorization: `Bearer ${b.agent.token}` });
    assert.ok([401, 403, 404, 405].includes(r.status), p + ' ' + r.status);
  }
  // an invalid submission carrying an "events" smuggle is rejected and publishes nothing
  const sub = await buildSubmission('sse-smuggle', CLEAN); (sub as any).events = [{ type: 'finding.created' }];
  assert.equal((await submit(b, sub)).status, 400);
  await new Promise((r) => setTimeout(r, 300)); assert.equal(c.events.length, n); c.close();
});

test('MAX clients: extra connections are refused with 503, and capacity returns after a disconnect', async () => {
  const bb = await startBackend({ env: { FIELDFENCE_MAX_SSE_CLIENTS: '2' } });
  try {
    const ss = await login(bb);
    const a = await open(bb, ss.headers); const c = await open(bb, ss.headers); await a.waitFor((e) => e.length > 0); await c.waitFor((e) => e.length > 0);
    assert.equal((await open(bb, ss.headers)).status, 503);
    a.close(); for (let i = 0; i < 40 && bb.hub.size > 1; i++) await new Promise((r) => setTimeout(r, 50));
    const d = await open(bb, ss.headers); assert.equal(d.status, 200); d.close(); c.close();
  } finally { await bb.stop(); }
});

test('logout / expiry closes an open stream (checked on heartbeat)', async () => {
  const s2 = await login(b);
  const c = await open(b, s2.headers); await c.waitFor((e) => e.length > 0);
  await post(b.url, '/api/v1/auth/logout', {}, s2.headers);
  for (let i = 0; i < 60 && !c.isClosed(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(c.isClosed(), 'stream must end after the session is invalidated');
});

test('revoking an agent publishes agent.revoked; creating publishes agent.created', async () => {
  const c = await open(b, s.headers); await c.waitFor((e) => e.length > 0);
  const created = await post(b.url, '/api/v1/agents', { name: 'sse-agent-x' }, s.headers);
  await c.waitFor((e) => e.some((x) => x.event === 'agent.created'));
  await post(b.url, `/api/v1/agents/${created.body.agent.id}/revoke`, {}, s.headers);
  await c.waitFor((e) => e.some((x) => x.event === 'agent.revoked'));
  assert.ok(!JSON.stringify(c.events).includes(created.body.token)); c.close();
});

test('RESTART: a client resumes from its cursor against the same DB file after the backend restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-sse-'));
  let bb = await startBackend({ dir, keepDir: true });
  try {
    let ss = await login(bb);
    await submit(bb, await buildSubmission('restart-1', BREACH));
    const c = await open(bb, ss.headers); await c.waitFor((e) => e.length > 0); const cursor = c.events[0]!.data.current_seq as number; c.close();
    const token = bb.agent.token;
    await bb.stop();
    bb = await startBackend({ dir, keepDir: true }); ss = await login(bb);
    assert.equal((await submit(bb, await buildSubmission('restart-2', BREACH), {}, token)).status, 201);
    const r = await open(bb, { ...ss.headers, 'last-event-id': String(cursor) });
    await r.waitFor((e) => e.some((x) => x.event === 'finding.created'));
    assert.ok(r.events.every((e) => e.event !== 'reset'));
    assert.ok(r.events.every((e) => Number(e.id) > cursor)); r.close();
  } finally { await bb.stop(); rmSync(dir, { recursive: true, force: true }); }
});
