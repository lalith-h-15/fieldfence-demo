// Analytics derived ONLY from the demo run's stage payloads and events. No constants, no illustrative values:
// a figure is null/absent until the stage that produces it has run.
import type { DemoEvent, Stage } from './demoApi.js';

export interface ScanRow { stageId: string; title: string; total: number; pass: number; drift: number; confirmed: number; other: number; exit: number | null; forbidden: number }
export interface Analytics {
  requests: { total: number; scanRequests: number; probeRequests: number; byStage: { stageId: string; title: string; n: number }[] };
  scans: ScanRow[];
  severity: { active: Record<string, number>; resolved: Record<string, number> };
  timeline: { events: { t: number; level: DemoEvent['level']; stage: string; actor: string; msg: string }[]; findings: { t: number; active: number; stageId: string; carried: boolean }[]; spanMs: number };
  compare: { before: Side; breach: Side | null; after: Side | null } | null;
}
export interface Side { label: string; pass: number; confirmed: number; forbidden: number; exit: number | null; activeFindings: number | null; checks: number }

const sum = (o: Record<string, number> | undefined, k: string) => o?.[k] ?? 0;

export function analyticsFor(stages: Stage[], events: DemoEvent[]): Analytics {
  const scans: ScanRow[] = stages.filter((s) => s.kind === 'scan').map((s) => {
    const total = s.results?.length ?? 0; const pass = sum(s.counts, 'PASS'), drift = sum(s.counts, 'DRIFT'), confirmed = sum(s.counts, 'CONFIRMED_BOPLA');
    return { stageId: s.id, title: s.title, total, pass, drift, confirmed, other: Math.max(0, total - pass - drift - confirmed), exit: s.exit_code ?? null, forbidden: (s.results ?? []).reduce((n, c) => n + c.breaches.length, 0) };
  });
  const byStage = stages.flatMap((s) => (s.kind === 'scan' ? [{ stageId: s.id, title: s.title, n: s.results?.length ?? 0 }] : s.kind === 'change' ? [{ stageId: s.id, title: s.title, n: 1 }] : []));
  const scanRequests = scans.reduce((n, s) => n + s.total, 0); const probeRequests = stages.filter((s) => s.kind === 'change').length;

  const tally = (list: { severity: string }[] | undefined) => { const o: Record<string, number> = {}; for (const f of list ?? []) o[f.severity] = (o[f.severity] ?? 0) + 1; return o; };
  const findingsStage = stages.find((s) => s.kind === 'findings'); const recheck = stages.find((s) => s.id === 'recheck');

  const t0 = events.length ? Date.parse(events[0]!.t) : 0;
  const ev = events.map((e) => ({ t: Date.parse(e.t) - t0, level: e.level, stage: e.stage, actor: e.actor, msg: e.msg }));
  // Active findings after each stage, only from stages that report it; other stages carry the previous value and are marked as carried.
  let cur = 0; const fpts: Analytics['timeline']['findings'] = [];
  for (const s of stages) {
    let v: number | null = null;
    if (s.kind === 'scan') v = s.backend?.findings_active ?? (s.id === 'evaluate' ? sum(s.counts, 'CONFIRMED_BOPLA') : null);
    if (s.kind === 'findings') v = s.findings?.length ?? 0;
    fpts.push({ t: Date.parse(s.finished_at) - t0, active: v ?? cur, stageId: s.id, carried: v === null });
    if (v !== null) cur = v;
  }
  const span = Math.max(1, ...ev.map((e) => e.t), ...fpts.map((p) => p.t));

  const side = (label: string, s: Stage | undefined, active: number | null): Side | null => s ? { label, pass: sum(s.counts, 'PASS'), confirmed: sum(s.counts, 'CONFIRMED_BOPLA'), forbidden: (s.results ?? []).reduce((n, c) => n + c.breaches.length, 0), exit: s.exit_code ?? null, activeFindings: active, checks: s.results?.length ?? 0 } : null;
  const base = stages.find((s) => s.id === 'baseline'); const ev3 = stages.find((s) => s.id === 'evaluate');
  const before = side('Before the change', base, base?.backend?.findings_active ?? null);
  return {
    requests: { total: scanRequests + probeRequests, scanRequests, probeRequests, byStage },
    scans, severity: { active: tally(findingsStage?.findings), resolved: tally(recheck?.resolved) },
    timeline: { events: ev, findings: fpts, spanMs: span },
    compare: before ? { before, breach: side('After the change', ev3, findingsStage ? findingsStage.findings?.length ?? 0 : null), after: side('After the fix', recheck, recheck?.backend?.findings_active ?? null) } : null,
  };
}
