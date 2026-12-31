// UI-level tests for the public site. The backend is MOCKED here (fetch stub) — these verify rendering,
// controls and request hygiene only. Real detection is tested in packages/backend/test/public-demo.test.ts
// and packages/e2e (real HTTP, real agent).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteApp } from '../src/site/SiteApp';

const check = (verdict: string, breaches: string[] = []) => ({ endpoint_id: 'student-self', identity: 's101', path: '/api/students/101', verdict, breaches, http_status: 200, status_result: 'STATUS_MATCH',
  observations: [{ property_path: 'id', decision: 'PASS_ALLOWED', policy_state: 'ALLOWED', presence: 'PRESENT' }, ...breaches.map((b) => ({ property_path: b, decision: 'ALERT_BREACH', policy_state: 'EXPLICITLY_DENIED', presence: 'PRESENT' }))],
  body: { id: 101, ...(breaches.length ? { risk_flag: 'X' } : {}) } });
const manifest = { stages: ['baseline', 'change', 'evaluate', 'finding', 'gate_fail', 'fix', 'recheck'].map((id, i) => ({ id, title: 'T' + id, simulated: [1, 4, 5].includes(i), summary: '' })), disclosure: { real: ['The agent'], simulated: ['The CI pipeline'], data: 'Synthetic.' }, limits: { idle_minutes: 10, max_concurrent_runs: 4 } };
const base = { finished_at: new Date().toISOString(), summary: '', simulated: false };
const stage0 = { ...base, id: 'baseline', index: 0, title: 'Clean baseline', kind: 'scan', results: [check('PASS')], counts: { PASS: 1 }, exit_code: 0 };

let calls: { method: string; path: string; init: RequestInit }[] = [];
beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), 'http://localhost').pathname; calls.push({ method: init.method ?? 'GET', path, init });
    const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
    if (path === '/api/public/v1/demo') return j(manifest);
    if (path === '/api/public/v1/demo/runs') return j({ run: { id: 'dm_0123456789abcdef', next_stage: 'baseline', complete: false, failed: false, stages: [], events: [{ seq: 1, t: new Date().toISOString(), level: 'info', msg: 'Isolated demo environment created' }], expires_at: '' } });
    if (path.endsWith('/advance')) return j({ stage: stage0, events: [{ seq: 2, t: new Date().toISOString(), level: 'ok', msg: 'Baseline finished' }], next_stage: 'change', complete: false });
    if (path.endsWith('/reset')) return j({ ok: true });
    return j({ error: { code: 'NOT_FOUND', message: 'nope' } }, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderAt = (p: string) => render(<SiteApp Router={({ children }) => <MemoryRouter initialEntries={[p]}>{children}</MemoryRouter>} />);

describe('public site (UI, mocked backend)', () => {
  it('landing page loads without login and offers START INTERACTIVE DEMO', () => {
    renderAt('/');
    expect(screen.getAllByText('START INTERACTIVE DEMO').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/password/i)).toBeNull();
    expect(screen.getByText(/Simulated, and labelled/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Team sign-in' })[0]!.getAttribute('href')).toBe('/console/');
    expect(calls.filter((c) => c.path.startsWith('/api/v1'))).toHaveLength(0); // never touches the protected API
  });

  it('demo page shows disclosure, starts a run with no credentials, and supports pause/step/replay', async () => {
    renderAt('/demo');
    expect(await screen.findByText('The CI pipeline')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'START INTERACTIVE DEMO' }));
    const pause = await screen.findByRole('button', { name: /Pause/ });
    fireEvent.click(pause);
    const step = screen.getByRole('button', { name: /Step/ });
    await waitFor(() => expect((step as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(step);
    await screen.findByText(/Stage 1 of 7/);
    expect(screen.getAllByText(/real execution/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('log').textContent).toContain('Baseline finished');
    // replay -> reset + new start
    fireEvent.click(screen.getByRole('button', { name: /Replay/ }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/reset'))).toBe(true));
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/public/v1/demo/runs' && c.method === 'POST')).toHaveLength(2));
    // hygiene: only public routes, never cookies, CSRF header on writes
    for (const c of calls) { expect(c.path.startsWith('/api/public/v1')).toBe(true); expect(c.init.credentials).toBe('omit'); if (c.method === 'POST') expect((c.init.headers as Record<string, string>)['x-fieldfence-csrf']).toBe('1'); }
  });

  it('shows an expiry message when the server says the run is gone', async () => {
    renderAt('/demo');
    await screen.findByText('The CI pipeline');
    fireEvent.click(screen.getByRole('button', { name: 'START INTERACTIVE DEMO' }));
    fireEvent.click(await screen.findByRole('button', { name: /Pause/ }));
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'gone' } }), { status: 404 }));
    const step = screen.getByRole('button', { name: /Step/ }); await waitFor(() => expect((step as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(step);
    expect((await screen.findByRole('alert')).textContent).toMatch(/expired/i);
  });

  it('unknown public path shows a not-found page, not the admin app', () => {
    renderAt('/nope'); expect(screen.getByText('Page not found')).toBeTruthy();
  });
});
