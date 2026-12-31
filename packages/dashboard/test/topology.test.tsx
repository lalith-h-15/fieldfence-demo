// UI tests for the topology and analytics components. Input is a HAND-WRITTEN FIXTURE shaped like the demo API's
// stage payloads (clearly not a live run): it checks rendering, interaction and accessibility only.
// Derivation against REAL run data is tested in packages/e2e/test/topology-analytics.test.ts.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsSection } from '../src/site/AnalyticsSection';
import { TopologySection } from '../src/site/TopologySection';
import type { DemoEvent, Stage } from '../src/site/demoApi';

const obs = (p: string, pol: string, dec: string) => ({ property_path: p, policy_state: pol, presence: 'PRESENT', decision: dec });
const chk = (breach = false) => ({ endpoint_id: 'student-self', identity: 's101', method: 'GET', path: '/api/students/101', expected_status: 200, http_status: 200, duration_ms: 3, verdict: breach ? 'CONFIRMED_BOPLA' : 'PASS', status_result: 'STATUS_MATCH', breaches: breach ? ['risk_flag'] : [], observations: [obs('id', 'ALLOWED', 'PASS_ALLOWED'), ...(breach ? [obs('risk_flag', 'EXPLICITLY_DENIED', 'ALERT_BREACH')] : [])], body: { id: 1 } }) as unknown as NonNullable<Stage['results']>[number];
const base = { summary: '', simulated: false, finished_at: '2026-12-31T10:00:00.000Z' };
const S: Stage[] = [
  { ...base, id: 'baseline', index: 0, title: 'Baseline', kind: 'scan', results: [chk()], counts: { PASS: 1 }, exit_code: 0, run_id: 'run_x', policy_fingerprint: 'abc', backend: { verified: true, findings_active: 0 } },
  { ...base, id: 'change', index: 1, title: 'Change', kind: 'change', added: ['risk_flag'], removed: [], simulated: true },
  { ...base, id: 'evaluate', index: 2, title: 'Evaluate', kind: 'scan', results: [chk(true)], counts: { CONFIRMED_BOPLA: 1 }, exit_code: 1, run_id: 'run_y', policy_fingerprint: 'abc' },
  { ...base, id: 'finding', index: 3, title: 'Finding', kind: 'findings', findings: [{ id: 1, class: 'CONFIRMED_BOPLA', category: 'SECURITY', severity: 'HIGH', identity: 's101', endpoint_id: 'student-self', path: '/api/students/101', property_path: 'risk_flag', policy_state: 'EXPLICITLY_DENIED', presence: 'PRESENT', explanation: 'x', active: true, evidence: null }] },
  { ...base, id: 'gate_fail', index: 4, title: 'Gate', kind: 'gate', status: 'failed', exit_code: 1, simulated: true },
];
const ev = (seq: number, stage: string, actor: DemoEvent['actor'], level: DemoEvent['level'], msg: string): DemoEvent => ({ seq, t: `2026-12-31T10:00:0${seq}.000Z`, level, stage, msg, actor });
const E: DemoEvent[] = [ev(1, 'baseline', 'agent', 'info', 'agent sends'), ev(2, 'evaluate', 'policy', 'fail', 'forbidden field risk_flag'), ev(3, 'gate_fail', 'ci', 'fail', 'gate failed')];

afterEach(cleanup);
const shows = (focus: number, busy = false) => render(<TopologySection stages={S.slice(0, focus + 1)} focus={focus} events={E.filter((e) => S.slice(0, focus + 1).some((s) => s.id === e.stage))} busy={busy} />);

describe('topology UI (fixture input)', () => {
  it('has the LIVE SECURITY TOPOLOGY heading, the six real components and an honest disclaimer', () => {
    shows(0);
    expect(screen.getByRole('heading', { name: 'LIVE SECURITY TOPOLOGY' })).toBeTruthy();
    for (const n of ['identity', 'agent', 'api', 'policy', 'backend', 'ci']) expect(document.querySelector(`.topo-svg [data-node="${n}"]`)).toBeTruthy();
    expect(document.querySelectorAll('.topo-svg [data-node]')).toHaveLength(6);
    expect(screen.getByText(/not real network traffic/i)).toBeTruthy();
  });
  it('colours follow stage data: amber at the change, red at the violation, CI red at the failed gate', () => {
    const { unmount } = shows(1); expect(document.querySelector('[data-edge="res"]')!.getAttribute('data-tone')).toBe('warn'); unmount();
    const r2 = shows(2); expect(document.querySelector('[data-edge="res"]')!.getAttribute('data-tone')).toBe('bad'); expect(document.querySelector('[data-node="policy"]')!.getAttribute('data-tone')).toBe('bad'); r2.unmount();
    shows(4); expect(document.querySelector('[data-node="ci"]')!.getAttribute('data-tone')).toBe('bad'); expect(document.querySelector('[data-edge="gate"]')!.getAttribute('data-active')).toBe('true');
  });
  it('packets animate only on active edges while executing, and stop when finished', () => {
    const { unmount } = shows(1, true);
    const lit = [...document.querySelectorAll('.topo-svg [data-edge]')].filter((e) => e.querySelector('.pkt')).map((e) => e.getAttribute('data-edge'));
    expect(lit.sort()).toEqual(['req', 'res']);
    unmount();
    shows(1, false);
    const afterDone = [...document.querySelectorAll('.topo-svg .pkt')];
    expect(afterDone).toHaveLength(0);
  });
  it('selecting a node shows its responsibility, state, events and the finding with the BOPLA explanation', () => {
    shows(3);
    fireEvent.click(document.querySelector('[data-node="backend"]')!);
    const p = screen.getByRole('complementary', { name: /Backend ingestion/ });
    expect(within(p).getByText(/Why this is a violation/)).toBeTruthy(); expect(within(p).getByText(/EXPLICITLY_DENIED/)).toBeTruthy();
    expect(within(p).getByText('HIGH')).toBeTruthy(); expect(within(p).getAllByText('risk_flag').length).toBeGreaterThan(0);
    fireEvent.click(document.querySelector('[data-node="agent"]')!);
    expect(within(screen.getByRole('complementary', { name: /FieldFence agent/ })).getByText('agent sends')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Follow the live stage/ })).toBeTruthy();
  });
  it('nodes are keyboard operable (Enter and arrow keys), edges have aria-labels, and the flow-list alternative lists every component and flow', () => {
    shows(2);
    const identity = document.querySelector('[data-node="identity"]') as SVGElement;
    const agent = document.querySelector('[data-node="agent"]') as SVGElement;
    identity.focus();
    fireEvent.keyDown(identity, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(agent);
    const api = document.querySelector('[data-node="api"]') as SVGElement; fireEvent.keyDown(api, { key: 'Enter' });
    expect(screen.getByRole('complementary', { name: /Student API/ })).toBeTruthy();
    const resEdge = document.querySelector('.topo-svg [data-edge="res"]')!;
    expect(resEdge.getAttribute('role')).toBe('img');
    expect(resEdge.getAttribute('aria-label')).toMatch(/Active, violation/i);
    fireEvent.click(screen.getByRole('button', { name: 'Flow list' }));
    expect(document.querySelectorAll('.fl-node')).toHaveLength(6); expect(document.querySelectorAll('.fl-edge')).toHaveLength(7);
    expect(document.querySelector('.fl-edge[data-edge="res"]')!.textContent).toMatch(/active · violation/);
  });
  it('small screens start in the flow list (no squeezed miniature)', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('720'), media: q, addEventListener() {}, removeEventListener() {} }));
    shows(0); expect(document.querySelector('.flowlist')).toBeTruthy(); expect(document.querySelector('.topo-svg')).toBeNull(); vi.unstubAllGlobals();
  });
});

describe('analytics UI (fixture input)', () => {
  it('shows nothing numeric before data exists, then figures that equal the payloads', () => {
    const { unmount } = render(<AnalyticsSection stages={[]} events={[]} />); expect(screen.getByText(/appear as stages complete/)).toBeTruthy(); unmount();
    render(<AnalyticsSection stages={S} events={E} />);
    expect(document.querySelector('.kpi-v')!.textContent).toBe('3'); // 1 + 1 scan checks + 1 probe, from the fixture
    expect(screen.getByText('1 PASS · 0 DRIFT · 0 CONFIRMED')).toBeTruthy(); expect(screen.getByText('0 PASS · 0 DRIFT · 1 CONFIRMED')).toBeTruthy();
    expect(screen.getByText('1 active · 0 resolved')).toBeTruthy(); expect(screen.getByText('not run yet')).toBeTruthy();
  });
});
