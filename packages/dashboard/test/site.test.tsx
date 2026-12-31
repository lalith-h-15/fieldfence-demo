// UI-level tests for the public site. The backend is MOCKED here (fetch stub) — these verify rendering,
// manual presenter-controlled progression, duplicate-click guards, and request hygiene.
// Real detection is tested in packages/backend/test/public-demo.test.ts and packages/e2e.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteApp } from '../src/site/SiteApp';

const check = (verdict: string, breaches: string[] = []) => ({ endpoint_id: 'student-self', identity: 's101', path: '/api/students/101', verdict, breaches, http_status: 200, status_result: 'STATUS_MATCH',
  observations: [{ property_path: 'id', decision: 'PASS_ALLOWED', policy_state: 'ALLOWED', presence: 'PRESENT' }, ...breaches.map((b) => ({ property_path: b, decision: 'ALERT_BREACH', policy_state: 'EXPLICITLY_DENIED', presence: 'PRESENT' }))],
  body: { id: 101, ...(breaches.length ? { risk_flag: 'X' } : {}) } });
const stageIds = ['baseline', 'change', 'evaluate', 'finding', 'gate_fail', 'fix', 'recheck'] as const;
const manifest = {
  stages: stageIds.map((id, i) => ({ id, title: 'T' + id, simulated: [1, 4, 5].includes(i), summary: '' })),
  disclosure: { real: ['The agent'], simulated: ['The CI pipeline'], data: 'Synthetic.' },
  limits: { idle_minutes: 10, max_concurrent_runs: 4 },
};
const base = { finished_at: new Date().toISOString(), summary: '', simulated: false };
const makeStage = (i: number) => {
  const id = stageIds[i]!;
  if (id === 'change' || id === 'fix') return { ...base, id, index: i, title: `Stage title ${i + 1}`, kind: 'change', simulated: true, added: id === 'change' ? ['risk_flag'] : [], removed: id === 'fix' ? ['risk_flag'] : [], json_diff: [] };
  if (id === 'finding') return { ...base, id, index: i, title: `Stage title ${i + 1}`, kind: 'findings', findings: [] };
  if (id === 'gate_fail') return { ...base, id, index: i, title: `Stage title ${i + 1}`, kind: 'gate', simulated: true, status: 'failed', exit_code: 1, pipeline: [] };
  return { ...base, id, index: i, title: `Stage title ${i + 1}`, kind: 'scan', results: [check(id === 'evaluate' ? 'CONFIRMED_BOPLA' : 'PASS', id === 'evaluate' ? ['risk_flag'] : [])], counts: { PASS: id === 'evaluate' ? 0 : 1, CONFIRMED_BOPLA: id === 'evaluate' ? 1 : 0 }, exit_code: id === 'evaluate' ? 1 : 0 };
};

let calls: { method: string; path: string; init: RequestInit }[] = [];
let nextIdx = 0;
let advanceDelay: (() => Promise<void>) | null = null;
const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  nextIdx = 0;
  advanceDelay = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    calls.push({ method: init.method ?? 'GET', path, init });
    if (path === '/api/public/v1/demo') return j(manifest);
    if (path === '/api/public/v1/demo/runs' && init.method === 'POST') {
      nextIdx = 0;
      return j({ run: { id: 'dm_0123456789abcdef', next_stage: 'baseline', complete: false, failed: false, stages: [], events: [{ seq: 1, t: new Date().toISOString(), level: 'info', stage: 'run', actor: 'api', msg: 'Isolated demo environment created' }], expires_at: '' } });
    }
    if (path.endsWith('/advance')) {
      if (advanceDelay) await advanceDelay();
      const i = nextIdx++;
      const complete = i >= stageIds.length - 1;
      return j({ stage: makeStage(i), events: [{ seq: i + 2, t: new Date().toISOString(), level: 'ok', stage: stageIds[i], actor: 'backend', msg: `Stage ${i + 1} finished` }], next_stage: complete ? null : stageIds[i + 1], complete });
    }
    if (path.endsWith('/reset')) return j({ ok: true, existed: true });
    return j({ error: { code: 'NOT_FOUND', message: 'nope' } }, 404);
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const renderAt = (p: string) => render(<SiteApp Router={({ children }) => <MemoryRouter initialEntries={[p]}>{children}</MemoryRouter>} />);
const advanceCalls = () => calls.filter((c) => c.path.endsWith('/advance'));

describe('public site (UI, mocked backend)', () => {
  it('landing page loads without login and offers START INTERACTIVE DEMO', () => {
    renderAt('/');
    expect(screen.getAllByText('START INTERACTIVE DEMO').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/password/i)).toBeNull();
    expect(screen.getByText(/Simulated, and labelled/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Team sign-in' })[0]!.getAttribute('href')).toBe('/console/');
    expect(calls.filter((c) => c.path.startsWith('/api/v1'))).toHaveLength(0); // never touches the protected API
  });

  it('Start Demo executes only Stage 1 and never auto-advances after waiting several seconds', async () => {
    renderAt('/demo');
    expect(await screen.findByText('The CI pipeline')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'START INTERACTIVE DEMO' }));
    await screen.findByText(/Stage 1 of 7 complete/);
    expect(advanceCalls()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Pause|Resume/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Next Step/ })).toBeTruthy();
    // Wait longer than the old 2.8s autoplay interval — Stage 2 must NOT run automatically.
    await new Promise((r) => setTimeout(r, 3200));
    expect(advanceCalls()).toHaveLength(1);
    expect(screen.getByText(/Stage 1 of 7 complete/)).toBeTruthy();
    // Hygiene: only public routes, never cookies, CSRF header on writes.
    for (const c of calls) {
      expect(c.path.startsWith('/api/public/v1')).toBe(true);
      expect(c.init.credentials).toBe('omit');
      if (c.method === 'POST') expect((c.init.headers as Record<string, string>)['x-fieldfence-csrf']).toBe('1');
    }
  });

  it('manual Next Step advances one stage at a time, Back revisits without calling backend, Stage 7 completes cleanly, Reset restarts', async () => {
    renderAt('/demo');
    await screen.findByText('The CI pipeline');
    fireEvent.click(screen.getByRole('button', { name: 'START INTERACTIVE DEMO' }));
    await screen.findByText(/Stage 1 of 7 complete/);
    expect(advanceCalls()).toHaveLength(1);

    // Step through Stages 2..7 one click at a time.
    for (let s = 2; s <= 7; s++) {
      const nextBtn = screen.getByRole('button', { name: /Next Step/ }) as HTMLButtonElement;
      expect(nextBtn.disabled).toBe(false);
      fireEvent.click(nextBtn);
      await screen.findByText(s < 7 ? new RegExp(`Stage ${s} of 7 complete`) : /Complete — Stage 7 of 7/);
      expect(advanceCalls()).toHaveLength(s);
    }

    // After Stage 7, Next Step is disabled and Stage 7 stays visible.
    expect((screen.getByRole('button', { name: /Next Step/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Complete — Stage 7 of 7/)).toBeTruthy();

    // Back revisits completed stages without calling the backend again.
    fireEvent.click(screen.getByRole('button', { name: '◂ Back' }));
    expect(screen.getAllByText(/Stage 6 of 7/).length).toBeGreaterThan(0);
    expect(advanceCalls()).toHaveLength(7);

    // Reset returns to the initial screen and allows starting a fresh run.
    fireEvent.click(screen.getByRole('button', { name: /Reset/ }));
    await screen.findByRole('button', { name: 'START INTERACTIVE DEMO' });
    expect(calls.some((c) => c.path.endsWith('/reset'))).toBe(true);
  });

  it('repeated rapid clicks on Next Step cannot execute the same stage twice', async () => {
    let release!: () => void;
    renderAt('/demo');
    await screen.findByText('The CI pipeline');
    fireEvent.click(screen.getByRole('button', { name: 'START INTERACTIVE DEMO' }));
    await screen.findByText(/Stage 1 of 7 complete/);
    expect(advanceCalls()).toHaveLength(1);

    advanceDelay = () => new Promise<void>((res) => { release = res; });
    const nextBtn = screen.getByRole('button', { name: /Next Step/ });
    fireEvent.click(nextBtn);
    fireEvent.click(nextBtn);
    fireEvent.click(nextBtn);
    expect(advanceCalls()).toHaveLength(2);
    expect(screen.getByRole('button', { name: /Running stage 2 of 7/ })).toBeTruthy();

    release();
    await screen.findByText(/Stage 2 of 7 complete/);
    expect(advanceCalls()).toHaveLength(2);
  });

  it('shows error and does not advance when a stage fails or the session expires', async () => {
    renderAt('/demo');
    await screen.findByText('The CI pipeline');
    fireEvent.click(screen.getByRole('button', { name: 'START INTERACTIVE DEMO' }));
    await screen.findByText(/Stage 1 of 7 complete/);
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => j({ error: { code: 'NOT_FOUND', message: 'gone' } }, 404));
    fireEvent.click(screen.getByRole('button', { name: /Next Step/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/expired/i));
    expect((screen.getByRole('button', { name: /Next Step/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/Stage 2 of 7/)).toBeNull();
  });

  it('unknown public path shows a not-found page, not the admin app', () => {
    renderAt('/nope'); expect(screen.getByText('Page not found')).toBeTruthy();
  });
});
