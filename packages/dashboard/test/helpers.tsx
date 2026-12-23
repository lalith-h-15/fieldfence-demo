import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { App } from '../src/App';
import type { EventSourceLike } from '../src/live';

export type Handler = (url: URL, init: RequestInit) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>;
export type Route = Handler | object;
export interface Mock { calls: { method: string; path: string }[]; routes: Map<string, Handler>; set: (path: string, h: Route) => void }

/** Installs a fake backend on global fetch. Routes are matched on pathname (without /api/v1). */
export function installApi(initial: Record<string, Route> = {}): Mock {
  const routes = new Map<string, Handler>();
  const m: Mock = { calls: [], routes, set: (p, h) => routes.set(p, typeof h === 'function' ? (h as Handler) : () => ({ body: h })) };
  for (const [p, h] of Object.entries(initial)) m.set(p, h);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname.replace('/api/v1', '');
    m.calls.push({ method: init.method ?? 'GET', path: path + url.search });
    const h = routes.get(path);
    const r = h ? await h(url, init) : { status: 404, body: { error: { code: 'NOT_FOUND', message: 'nope' } } };
    const status = r.status ?? 200;
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status, headers: { 'content-type': 'application/json' } });
  }));
  return m;
}

export class FakeES implements EventSourceLike {
  static all: FakeES[] = [];
  listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  onerror: ((e: Event) => void) | null = null; onopen: ((e: Event) => void) | null = null; readyState = 0; closed = false;
  constructor(public url: string) { FakeES.all.push(this); }
  addEventListener(t: string, f: (e: MessageEvent) => void) { this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]); }
  close() { this.closed = true; this.readyState = 2; }
  open() { this.readyState = 1; this.onopen?.(new Event('open')); }
  emit(type: string, data: unknown, id?: number) { for (const f of this.listeners.get(type) ?? []) f(new MessageEvent(type, { data: JSON.stringify(data), lastEventId: id === undefined ? '' : String(id) })); }
  fail(closed = false) { if (closed) this.readyState = 2; else this.readyState = 0; this.onerror?.(new Event('error')); }
  static reset() { FakeES.all = []; }
  static get last(): FakeES { return FakeES.all[FakeES.all.length - 1]!; }
}

export function renderApp(path = '/') {
  vi.stubGlobal('EventSource', FakeES);
  const Router = ({ children }: { children: React.ReactNode }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;
  return render(<App Router={Router} />);
}

// ---- fixtures
export const run = (o: Partial<import('../src/types').Run> = {}): import('../src/types').Run => ({ run_id: 'run_aaaaaaaaaaaaaaaa', agent_id: 'ag_1', agent_name: 'laptop-agent', run_label: 'demo-1', mode: 'run', started_at: new Date().toISOString(), finished_at: new Date().toISOString(), received_at: new Date().toISOString(), target_origin: 'http://10.0.0.5:4100', execution_count: 13, finding_count: 0, passed: 13, operational_errors: 0, security_findings: 0, drift_findings: 0, ...o });
export const overview = (o: Partial<import('../src/types').Overview> = {}): import('../src/types').Overview => ({
  totals: { executions: 13, passed: 13, operational_errors: 0, failed_checks: 0, not_evaluated: 0 }, verdicts: { PASS: 13 },
  findings: { confirmed_security_active: 0, confirmed_security_all_time: 0, unreviewed_drift_active: 0, unreviewed_drift_all_time: 0, by_class_active: {} },
  agents: { total: 1, online: 1, revoked: 0 }, recent_runs: [run()], latest_run: run(), targets: [], event_seq: 5, ...o });
export const finding = (o: Partial<import('../src/types').Finding> = {}): import('../src/types').Finding => ({
  id: 1, finding_key: 'k', execution_id: 'ex_' + 'a'.repeat(24), run_id: 'run_aaaaaaaaaaaaaaaa', agent_id: 'ag_1', agent_name: 'laptop-agent', class: 'CONFIRMED_BOPLA', category: 'SECURITY', severity: 'HIGH', identity: 's101',
  endpoint_id: 'student-self', path: '/api/students/101', property_path: 'risk_flag', policy_state: 'EXPLICITLY_DENIED', presence: 'PRESENT', explanation: 'EXPLICITLY_DENIED + PRESENT = confirmed breach', mode: 'run',
  target_origin: 'http://10.0.0.5:4100', api_version: 'v2', created_at: new Date().toISOString(), http_status: 200, active: true, occurrences: 1, ...o });
export const AUTH = { '/auth/me': { user: { username: 'admin' } }, '/agents': { items: [] }, '/targets': { items: [] } };
