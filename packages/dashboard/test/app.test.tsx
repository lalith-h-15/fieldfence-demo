import { screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH, FakeES, finding, installApi, overview, renderApp, run } from './helpers';
import type { Mock } from './helpers';

beforeEach(() => { FakeES.reset(); });
afterEach(() => { vi.unstubAllGlobals(); });
const unauth = () => ({ status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in required.' } } });

describe('authentication boundary', () => {
  it('shows the sign-in page (and no data, no live stream) when there is no session', async () => {
    const m = installApi({ '/auth/me': unauth });
    renderApp();
    expect(await screen.findByRole('heading', { name: /FieldFence/ })).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toBeInTheDocument();
    expect(m.calls.some((c) => c.path.startsWith('/overview'))).toBe(false);
    expect(FakeES.all).toHaveLength(0);
  });

  it('rejects wrong credentials with a generic message and signs in with right ones', async () => {
    let ok = false;
    const m = installApi({ '/auth/me': unauth, '/auth/login': (_u, init) => { const b = JSON.parse(String(init.body)); ok = b.password === 'right-password-123'; return ok ? { body: { user: { username: 'admin' } } } : { status: 401, body: { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' } } }; }, '/overview': overview(), '/agents': { items: [] } });
    renderApp();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Password'), 'wrong-password-1');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid username or password.');
    await user.type(screen.getByLabelText('Password'), 'right-password-123');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeInTheDocument();
    const login = m.calls.filter((c) => c.path === '/auth/login'); expect(login).toHaveLength(2);
  });

  it('updates default username to demo reviewer when /demo/info resolves after /auth/me', async () => {
    let resolveDemo!: (v: { body: unknown }) => void;
    const demoPromise = new Promise<{ body: unknown }>((res) => { resolveDemo = res; });
    installApi({
      '/auth/me': unauth,
      '/demo/info': () => demoPromise as unknown as { body: unknown },
    });
    renderApp();
    const input = (await screen.findByLabelText('Username')) as HTMLInputElement;
    expect(input.value).toBe('admin');
    act(() => resolveDemo({ body: { enabled: true, reviewer_username: 'reviewer', reviewer_hint: null } }));
    await waitFor(() => expect(input.value).toBe('reviewer'));
  });

  it('sends the CSRF header on state-changing requests', async () => {
    const seen: Record<string, string>[] = [];
    installApi({ '/auth/me': unauth, '/auth/login': (_u, init) => { seen.push(init.headers as Record<string, string>); return { status: 401, body: { error: { code: 'X', message: 'x' } } }; } });
    renderApp(); const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Password'), 'whatever-123456'); await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(seen).toHaveLength(1)); expect(seen[0]!['x-fieldfence-csrf']).toBe('1');
  });

  it('a 401 in the middle of a session returns to the sign-in page', async () => {
    let expired = false;
    installApi({ ...AUTH, '/overview': () => (expired ? unauth() : { body: overview() }) });
    renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    expired = true;
    act(() => FakeES.last.emit('run.ingested', { seq: 6, run_label: 'x', findings: 0 }, 6));
    expect(await screen.findByLabelText('Password', {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('shows a clear error (not a blank page) when the backend is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    renderApp();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Backend unreachable/);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('overview', () => {
  it('renders only what the API returned', async () => {
    installApi({ ...AUTH, '/overview': overview({ totals: { executions: 77, passed: 70, operational_errors: 2, failed_checks: 0, not_evaluated: 0 }, findings: { confirmed_security_active: 3, confirmed_security_all_time: 5, unreviewed_drift_active: 1, unreviewed_drift_all_time: 1, by_class_active: { CONFIRMED_BOPLA: 3, UNREVIEWED_DRIFT: 1 } } }) });
    renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    const stats = within(screen.getByRole('group', { name: 'Key numbers' }));
    expect(stats.getByText('77')).toBeInTheDocument();
    expect(stats.getByText('Confirmed security findings (active)').previousElementSibling).toHaveTextContent('3');
    expect(stats.getByText('Unreviewed drift (active)').previousElementSibling).toHaveTextContent('1');
    expect(screen.getByText(/not a confirmed vulnerability/i)).toBeInTheDocument();
  });

  it('empty database → an explanatory empty state, not zero-filled fake success', async () => {
    installApi({ ...AUTH, '/overview': overview({ totals: { executions: 0, passed: 0, operational_errors: 0, failed_checks: 0, not_evaluated: 0 }, verdicts: {}, recent_runs: [], latest_run: null }) });
    renderApp();
    expect(await screen.findByText('No runs yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing received yet')).toBeInTheDocument();
  });

  it('API failure shows an error with Retry, and Retry recovers', async () => {
    let fail = true;
    installApi({ ...AUTH, '/overview': () => (fail ? { status: 500, body: { error: { code: 'INTERNAL', message: 'Internal error.' } } } : { body: overview() }) });
    renderApp();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load data');
    fail = false; await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeInTheDocument();
  });

  it('topology draws nodes only for agents/targets that exist in the data', async () => {
    const t = { agent_id: 'ag_1', agent_name: 'laptop-agent', target_origin: 'http://10.0.0.5:4100', target_meta: null, run_id: 'r', received_at: new Date().toISOString(), mode: 'run', executions: 13, no_response: 13, health: 'UNREACHABLE' as const };
    const m = installApi({ ...AUTH, '/overview': overview({ agents: { total: 1, online: 1, revoked: 0, items: [{ id: 'ag_1', name: 'laptop-agent', status: 'ONLINE' }] }, targets: [t] }) });
    renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    expect(await screen.findByTestId('node-agent-laptop-agent')).toHaveTextContent('Online');
    expect(screen.getByTestId('node-target-http://10.0.0.5:4100')).toHaveTextContent('Unreachable');
    expect(m.calls.some((c) => c.path === '/agents')).toBe(false);
  });

  it('reviewer overview renders topology without calling admin-only /agents endpoint', async () => {
    const t = { agent_id: 'ag_demo', agent_name: 'demo-agent', target_origin: 'http://127.0.0.1:4100', target_meta: null, run_id: 'r1', received_at: new Date().toISOString(), mode: 'run', executions: 13, no_response: 0, health: 'REACHABLE' as const };
    const m = installApi({
      '/auth/me': { user: { username: 'reviewer', role: 'reviewer' } },
      '/agents': () => ({ status: 403, body: { error: { code: 'FORBIDDEN', message: 'This action requires an administrator account.' } } }),
      '/overview': overview({ agents: { total: 1, online: 0, revoked: 0, items: [{ id: 'ag_demo', name: 'demo-agent', status: 'OFFLINE' }] }, targets: [t] }),
    });
    renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    expect(await screen.findByTestId('node-agent-demo-agent')).toHaveTextContent('Offline');
    expect(screen.getByTestId('node-target-http://127.0.0.1:4100')).toHaveTextContent('Reachable');
    expect(m.calls.some((c) => c.path === '/agents')).toBe(false);
  });
});

describe('live updates', () => {
  it('a run.ingested event refreshes the numbers without a page reload', async () => {
    let n = 0;
    installApi({ ...AUTH, '/overview': () => ({ body: overview({ findings: { confirmed_security_active: n, confirmed_security_all_time: n, unreviewed_drift_active: 0, unreviewed_drift_all_time: 0, by_class_active: {} } }) }) });
    renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    act(() => { FakeES.last.open(); FakeES.last.emit('hello', { current_seq: 5 }); });
    const val = () => screen.getByText('Confirmed security findings (active)').previousElementSibling!;
    expect(val()).toHaveTextContent('0');
    n = 4; act(() => FakeES.last.emit('run.ingested', { seq: 6, run_label: 'breach-1', findings: 4 }, 6));
    await waitFor(() => expect(val()).toHaveTextContent('4'), { timeout: 3000 });
  });

  it('shows Live, then Reconnecting when the stream drops, then refetches everything on recovery', async () => {
    const m: Mock = installApi({ ...AUTH, '/overview': overview() });
    renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    act(() => FakeES.last.open());
    expect(screen.getByTestId('connection-status')).toHaveTextContent('Live');
    const before = m.calls.filter((c) => c.path.startsWith('/overview')).length;
    act(() => FakeES.last.fail(false));
    expect(screen.getByTestId('connection-status')).toHaveTextContent(/Reconnecting/);
    expect(screen.getByRole('alert', { name: '' })).toBeTruthy();
    act(() => FakeES.last.open());
    await waitFor(() => expect(screen.getByTestId('connection-status')).toHaveTextContent('Live'));
    await waitFor(() => expect(m.calls.filter((c) => c.path.startsWith('/overview')).length).toBeGreaterThan(before), { timeout: 3000 });
  });

  it('when the browser gives up (CLOSED) a new stream is opened that resumes from the last seen id', async () => {
    installApi({ ...AUTH, '/overview': overview() });
    const { unmount } = renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    act(() => { FakeES.last.open(); FakeES.last.emit('run.ingested', { seq: 42, run_label: 'x', findings: 0 }, 42); });
    const first = FakeES.last;
    act(() => first.fail(true));
    await waitFor(() => expect(FakeES.all.length).toBe(2), { timeout: 4000 });
    expect(FakeES.last.url).toContain('lastEventId=42');
    unmount(); expect(FakeES.last.closed).toBe(true);
  });

  it('a reset event triggers a full re-read', async () => {
    const m = installApi({ ...AUTH, '/overview': overview() });
    renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    const n = m.calls.filter((c) => c.path.startsWith('/overview')).length;
    act(() => FakeES.last.emit('reset', { reason: 'cursor_ahead', current_seq: 3 }, 3));
    await waitFor(() => expect(m.calls.filter((c) => c.path.startsWith('/overview')).length).toBeGreaterThan(n), { timeout: 3000 });
  });
});

describe('findings', () => {
  const page = (items: ReturnType<typeof finding>[]) => ({ items, total: items.length });
  it('lists findings, distinguishes drift from confirmed, and defaults to ACTIVE', async () => {
    const m = installApi({ ...AUTH, '/findings': page([finding(), finding({ id: 2, class: 'UNREVIEWED_DRIFT', category: 'DRIFT', severity: 'REVIEW', property_path: 'grade_explanation', policy_state: 'UNREVIEWED' })]) });
    renderApp('/findings');
    const rows = await screen.findAllByRole('row');
    expect(within(rows[1]!).getByText('Confirmed BOPLA')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Unreviewed drift')).toBeInTheDocument();
    expect(within(rows[2]!).queryByText(/Confirmed/)).toBeNull();
    expect(m.calls.find((c) => c.path.startsWith('/findings'))!.path).toContain('status=active');
  });
  it('filters are sent to the server; empty result shows an empty state', async () => {
    const m = installApi({ ...AUTH, '/findings': (u) => ({ body: u.searchParams.get('class') === 'BOLA_VIOLATION' ? page([]) : page([finding()]) }) });
    renderApp('/findings'); await screen.findByText('risk_flag');
    await userEvent.setup().selectOptions(screen.getByLabelText('Class'), 'BOLA_VIOLATION');
    expect(await screen.findByText('No findings match these filters')).toBeInTheDocument();
    expect(m.calls.some((c) => c.path.includes('class=BOLA_VIOLATION'))).toBe(true);
  });
  it('no active findings → positive empty state', async () => {
    installApi({ ...AUTH, '/findings': page([]) }); renderApp('/findings');
    expect(await screen.findByText('No active findings')).toBeInTheDocument();
  });
  it('drift detail says it is NOT a confirmed vulnerability; breach detail shows fingerprints, never values', async () => {
    const ev = { evidence_kind: 'LEAF', property_path: 'risk_flag', decision: 'ALERT_BREACH', leaf_kinds: ['VALUE'], occurrences: 1, value_types: ['string'], max_value_length: 18, fingerprint: { algorithm: 'HMAC-SHA256', key_id: 'a1b2c3d4', digest: 'f'.repeat(64) }, preview: null };
    installApi({ ...AUTH, '/findings/1': { ...finding(), evidence: ev }, '/findings/2': finding({ id: 2, class: 'UNREVIEWED_DRIFT', category: 'DRIFT', severity: 'REVIEW', explanation: 'x' }) });
    const { unmount } = renderApp('/findings/2');
    expect(await screen.findByRole('note')).toHaveTextContent(/not a confirmed vulnerability/i); expect(screen.queryByText(/Confirmed by the deterministic/)).toBeNull();
    unmount(); renderApp('/findings/1');
    expect(await screen.findByText(/Confirmed by the deterministic frozen rules/)).toBeInTheDocument();
    expect(screen.getByText(/HMAC-SHA256:a1b2c3d4:f{64}/)).toBeInTheDocument(); expect(screen.getByText(/never uploads the leaked value/)).toBeInTheDocument();
  });
  it('unknown finding → not found state', async () => {
    installApi({ ...AUTH }); renderApp('/findings/999');
    expect(await screen.findByText('Finding not found')).toBeInTheDocument();
  });
});

describe('execution history', () => {
  it('lists executions, passes run filter to the API and shows detail', async () => {
    const ex = { execution_id: 'ex_' + 'b'.repeat(24), run_id: 'run_aaaaaaaaaaaaaaaa', agent_id: 'ag_1', agent_name: 'laptop-agent', target_origin: null, run_label: 'demo-1', mode: 'run', external_ref: null, endpoint_id: 'student-self', identity: 's101', path: '/api/students/101', expected_status: 200, http_status: 200, started_at: new Date().toISOString(), duration_ms: 12, status_result: 'STATUS_MATCH', bola_result: 'BOLA_OWNERSHIP_CONFIRMED', bopla_outcome: 'EVALUATED', verdict: 'PASS', exit_code: 0, operational_code: null, finding_count: 0 };
    const m = installApi({ ...AUTH, '/executions': { items: [ex], total: 1 }, [`/executions/${ex.execution_id}`]: { ...ex, findings: [] } });
    renderApp('/executions?run_id=run_aaaaaaaaaaaaaaaa');
    expect(await screen.findByText('/api/students/101')).toBeInTheDocument();
    expect(m.calls.some((c) => c.path.includes('run_id=run_aaaaaaaaaaaaaaaa'))).toBe(true);
    await userEvent.setup().click(screen.getByRole('link', { name: /Pass/ }));
    expect(await screen.findByText('No findings')).toBeInTheDocument();
    expect(screen.getByText('BOLA_OWNERSHIP_CONFIRMED')).toBeInTheDocument();
  });
  it('empty history', async () => { installApi({ ...AUTH, '/executions': { items: [], total: 0 } }); renderApp('/executions'); expect(await screen.findByText('No executions')).toBeInTheDocument(); });
});

describe('agents & targets', () => {
  const agent = (o = {}) => ({ id: 'ag_1', name: 'laptop-agent', created_at: new Date().toISOString(), created_by: 'admin', revoked_at: null, last_seen_at: null, last_run_at: null, runs: 0, status: 'OFFLINE', ...o });
  it('token is displayed exactly once and is gone after dismissal; list never shows it', async () => {
    const TOKEN = 'ffa.ag_deadbeef0001.' + 'S'.repeat(43);
    let created = false;
    const m = installApi({ ...AUTH, '/agents': (_u, init) => init.method === 'POST' ? (created = true, { status: 201, body: { agent: { id: 'ag_2', name: 'second', created_at: '' }, token: TOKEN, notice: 'n' } }) : { body: { items: created ? [agent(), agent({ id: 'ag_2', name: 'second' })] : [agent()] } } });
    renderApp('/agents'); const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Agent name'), 'second'); await user.click(screen.getByRole('button', { name: /Create agent/ }));
    expect(await screen.findByLabelText('Agent token')).toHaveTextContent(TOKEN);
    expect(m.calls.find((c) => c.method === 'POST')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /I have saved it/ }));
    expect(screen.queryByText(TOKEN)).toBeNull();
    expect(document.body.textContent).not.toContain(TOKEN);
  });
  it('revoking requires an explicit confirmation step', async () => {
    let revoked = false;
    const m = installApi({ ...AUTH, '/agents': () => ({ body: { items: [agent(revoked ? { status: 'REVOKED', revoked_at: new Date().toISOString() } : {})] } }), '/agents/ag_1/revoke': () => { revoked = true; return { body: { ok: true } }; } });
    renderApp('/agents'); const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Revoke laptop-agent' }));
    expect(m.calls.some((c) => c.path.endsWith('/revoke'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm revoke' }));
    await waitFor(() => expect(m.calls.some((c) => c.path.endsWith('/revoke') && c.method === 'POST')).toBe(true));
    expect(await screen.findByText('Revoked')).toBeInTheDocument();
  });
  it('duplicate-name error from the server is shown', async () => {
    installApi({ ...AUTH, '/agents': (_u, init) => init.method === 'POST' ? { status: 409, body: { error: { code: 'NAME_IN_USE', message: 'An active agent with this name already exists.' } } } : { body: { items: [] } } });
    renderApp('/agents'); const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Agent name'), 'dup'); await user.click(screen.getByRole('button', { name: /Create agent/ }));
    expect(await screen.findByText(/already exists/)).toBeInTheDocument();
  });
  it('targets table shows health and serializer from data; empty states', async () => {
    installApi({ ...AUTH, '/agents': { items: [] }, '/targets': { items: [{ agent_id: 'ag_1', agent_name: 'laptop-agent', target_origin: 'http://10.0.0.5:4100', target_meta: { serializer: 'v2', added_fields: ['risk_flag'] }, run_id: 'r', received_at: new Date().toISOString(), mode: 'run', executions: 13, no_response: 0, health: 'REACHABLE' }] } });
    renderApp('/agents');
    expect(await screen.findByText('No agents registered')).toBeInTheDocument();
    expect(await screen.findByText('http://10.0.0.5:4100')).toBeInTheDocument(); expect(screen.getByText(/v2 \(\+risk_flag\)/)).toBeInTheDocument();
  });
});

describe('settings & accessibility', () => {
  it('system health shows real values and warnings; secrets are redacted', async () => {
    installApi({ ...AUTH, '/system': { version: '0.1.0', node: 'v22', uptime_seconds: 120, bind: { host: '0.0.0.0', port: 4200, loopback_only: false }, database: { schema_version: 1, latest_migration: 1, rows: { runs: 3 }, event_range: { min: 1, max: 9 } }, sse: { connected_clients: 2, max_clients: 200, retention_events: 5000 }, config: { admin_bootstrap_password_configured: true }, warnings: ['Backend is bound to a non-loopback address.'] } });
    renderApp('/settings');
    expect(await screen.findByText(/non-loopback address/)).toBeInTheDocument(); expect(screen.getByText('network-reachable')).toBeInTheDocument();
    expect(screen.getByText('events 1–9 (keeps last 5000)')).toBeInTheDocument();
  });
  it('has landmarks, a skip link, labelled nav and an aria-live connection status', async () => {
    installApi({ ...AUTH, '/overview': overview() }); renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    expect(screen.getByRole('main')).toBeInTheDocument(); expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main');
    expect(screen.getByTestId('connection-status')).toHaveAttribute('aria-live', 'polite');
    for (const t of screen.getAllByRole('table')) expect(within(t).getAllByRole('columnheader').length).toBeGreaterThan(0);
  });
  it('mode selector re-queries with the chosen data set', async () => {
    const m = installApi({ ...AUTH, '/overview': overview() }); renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    await userEvent.setup().selectOptions(screen.getByLabelText('Data set'), 'benchmark');
    await waitFor(() => expect(m.calls.some((c) => c.path === '/overview?mode=benchmark')).toBe(true));
  });
  it('sign out calls the API and returns to the sign-in page', async () => {
    const m = installApi({ ...AUTH, '/overview': overview(), '/auth/logout': { ok: true } }); renderApp(); await screen.findByRole('heading', { name: 'Overview' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByLabelText('Password')).toBeInTheDocument(); expect(m.calls.some((c) => c.path === '/auth/logout' && c.method === 'POST')).toBe(true);
  });
});

describe('review queue', () => {
  const item = (o: Record<string, unknown> = {}) => ({ policy_key: 's101|/api/students/101/marks', identity: 's101', path: '/api/students/101/marks', property_path: 'grade_explanation', finding_id: 7, first_seen: new Date().toISOString(), last_seen: new Date().toISOString(), occurrences: 2, status: 'PENDING', decision: null, ...o });
  const data = (items: unknown[], history: unknown[] = []) => ({ items, counts: { PENDING: items.filter((i: any) => i.status === 'PENDING').length, ALLOWED: 0, BLOCKED: 0, WAIVED: 0 }, history });

  it('lists pending drift as "Needs review" (never as a vulnerability) and explains what each choice does', async () => {
    installApi({ ...AUTH, '/reviews': data([item()]) }); renderApp('/review');
    expect(await screen.findByRole('heading', { name: 'Review queue' })).toBeInTheDocument();
    expect(await screen.findByText('grade_explanation')).toBeInTheDocument();
    expect(screen.getAllByText('Needs review').length).toBeGreaterThan(0);
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /not\s+a confirmed vulnerability/.test(el.textContent ?? ''))).toBeInTheDocument();
    expect(screen.getByText(/--apply-reviews/)).toBeInTheDocument();
  });

  it('Block requires a reason; submitting sends finding_id, decision and note (never a reviewer name) with the CSRF header', async () => {
    let posted: any = null; let headers: any = null;
    const m = installApi({ ...AUTH, '/reviews': (_u, init) => { if (init.method === 'POST') { posted = JSON.parse(String(init.body)); headers = init.headers; return { status: 201, body: { decision: {} } }; } return { body: data([item()]) }; } });
    renderApp('/review'); const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Review grade_explanation' }));
    await user.click(screen.getByLabelText('Block'));
    const reason = screen.getByLabelText('Reason') as HTMLInputElement; expect(reason.required).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Record decision' }));
    expect(m.calls.some((c) => c.method === 'POST')).toBe(false); // the browser blocks an empty required field
    await user.type(reason, 'internal grading note');
    await user.click(screen.getByRole('button', { name: 'Record decision' }));
    await waitFor(() => expect(posted).not.toBeNull());
    expect(posted).toEqual({ finding_id: 7, decision: 'BLOCK', note: 'internal grading note' });
    expect(headers['x-fieldfence-csrf']).toBe('1');
  });

  it('Waive sends an expiry; Allow needs no reason; server errors are shown, not swallowed', async () => {
    const bodies: any[] = []; let fail = true;
    installApi({ ...AUTH, '/reviews': (_u, init) => { if (init.method === 'POST') { bodies.push(JSON.parse(String(init.body))); return fail ? { status: 409, body: { error: { code: 'NOT_REVIEWABLE', message: 'Only unreviewed drift can be reviewed.' } } } : { status: 201, body: {} }; } return { body: data([item()]) }; } });
    renderApp('/review'); const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Review grade_explanation' }));
    await user.click(screen.getByRole('button', { name: 'Record decision' })); // default = Allow, no reason
    expect(await screen.findByRole('alert')).toHaveTextContent('Only unreviewed drift can be reviewed.');
    expect(bodies[0]).toMatchObject({ decision: 'ALLOW' }); expect(bodies[0].expires_at).toBeUndefined();
    fail = false;
    await user.click(screen.getByLabelText('Waive')); await user.type(screen.getByLabelText('Reason'), 'accepted for release 4');
    await user.click(screen.getByRole('button', { name: 'Record decision' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1].decision).toBe('WAIVE'); expect(Date.parse(bodies[1].expires_at)).toBeGreaterThan(Date.now());
  });

  it('shows the history log with who/when/why, and an honest empty state', async () => {
    installApi({ ...AUTH, '/reviews': data([item({ status: 'BLOCKED' })], [{ id: 1, policy_key: 'k|/p', property_path: 'grade_explanation', decision: 'BLOCK', reviewer: 'asha', note: 'internal grading note', decided_at: new Date().toISOString(), expires_at: null, finding_id: 7 }]) });
    renderApp('/review');
    const hist = await screen.findByRole('table', { name: 'Most recent review decisions' });
    expect(within(hist).getByText('asha')).toBeInTheDocument(); expect(within(hist).getByText('internal grading note')).toBeInTheDocument(); expect(within(hist).getByText('Blocked')).toBeInTheDocument();
  });
  it('empty queue and empty history are explained, not blank', async () => {
    installApi({ ...AUTH, '/reviews': data([]) }); renderApp('/review');
    expect(await screen.findByText('Nothing to review')).toBeInTheDocument(); expect(screen.getByText('No decisions yet')).toBeInTheDocument();
  });
  it('a review.decided event triggers a re-read (another reviewer sees the change live)', async () => {
    let n = 0; const m = installApi({ ...AUTH, '/reviews': () => { n++; return { body: data([]) }; } });
    renderApp('/review'); await screen.findByText('Nothing to review'); const before = m.calls.filter((c) => c.path === '/reviews').length;
    act(() => FakeES.last.emit('review.decided', { seq: 9, decision: 'ALLOW' }, 9));
    await waitFor(() => expect(m.calls.filter((c) => c.path === '/reviews').length).toBeGreaterThan(before));
    expect(n).toBeGreaterThan(1);
  });
});
