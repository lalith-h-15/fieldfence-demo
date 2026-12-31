import { useMemo } from 'react';
import type { DemoEvent, Stage } from './demoApi';
import { analyticsFor } from './analytics.js';
import type { Side } from './analytics.js';

const C = { pass: '#34d399', drift: '#fbbf24', bad: '#ff6b7a', other: '#64748b', info: '#22d3ee', sim: '#8b5cf6' };
const LEVEL_C: Record<string, string> = { info: C.info, ok: C.pass, fail: C.bad, sim: C.sim };

export function AnalyticsSection({ stages, events }: { stages: Stage[]; events: DemoEvent[] }) {
  const a = useMemo(() => analyticsFor(stages, events), [stages, events]);
  const none = stages.length === 0;
  const sev = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'REVIEW'];
  const sevKeys = [...new Set([...Object.keys(a.severity.active), ...Object.keys(a.severity.resolved)])].sort((x, y) => sev.indexOf(x) - sev.indexOf(y));
  const maxSev = Math.max(1, ...Object.values(a.severity.active), ...Object.values(a.severity.resolved));
  return (
    <section className="analytics" aria-labelledby="an-h">
      <h2 id="an-h">Security analytics</h2>
      <p className="small muted">Every figure below is computed from this run&apos;s results and events as they arrive. Nothing is preset.</p>
      {none ? <p className="empty">Figures appear as stages complete.</p> : (
        <div className="an-grid">
          <div className="panel kpis" aria-label="Request counts">
            <Kpi label="API requests made" value={a.requests.total} hint={`${a.requests.scanRequests} in scans + ${a.requests.probeRequests} probe`} />
            <Kpi label="Agent scans" value={a.scans.length} hint={a.scans.map((s) => s.stageId).join(' · ')} />
            <Kpi label="Forbidden fields returned" value={a.scans.at(-1)?.forbidden ?? 0} hint="in the latest scan" tone={(a.scans.at(-1)?.forbidden ?? 0) > 0 ? 'bad' : 'ok'} />
            <Kpi label="Active findings" value={a.compare?.after?.activeFindings ?? a.compare?.breach?.activeFindings ?? a.compare?.before.activeFindings ?? 0} hint={`${Object.values(a.severity.resolved).reduce((x, y) => x + y, 0)} resolved`} tone={(a.compare?.after?.activeFindings ?? a.compare?.breach?.activeFindings ?? 0) > 0 ? 'bad' : 'ok'} />
          </div>

          <div className="panel" role="group" aria-labelledby="an-v">
            <h3 id="an-v">Verdicts per scan</h3>
            {a.scans.map((s) => (
              <div key={s.stageId} className="vbar" data-scan={s.stageId}>
                <span className="vbar-l">{s.title}</span>
                <svg viewBox="0 0 300 16" className="vbar-svg" role="img" aria-label={`${s.title}: ${s.pass} PASS, ${s.drift} DRIFT, ${s.confirmed} CONFIRMED_BOPLA, ${s.other} other`}>
                  {bars(s.total, [[s.pass, C.pass], [s.drift, C.drift], [s.confirmed, C.bad], [s.other, C.other]])}
                </svg>
                <span className="vbar-n small">{s.pass} PASS · {s.drift} DRIFT · {s.confirmed} CONFIRMED</span>
              </div>
            ))}
            <ul className="legend legend-sm"><li><span style={{ background: C.pass }} />PASS</li><li><span style={{ background: C.drift }} />DRIFT</li><li><span style={{ background: C.bad }} />CONFIRMED_BOPLA</li></ul>
          </div>

          <div className="panel" role="group" aria-labelledby="an-s">
            <h3 id="an-s">Finding severity</h3>
            {sevKeys.length === 0 ? <p className="small muted">No findings recorded yet.</p> : sevKeys.map((k) => (
              <div key={k} className="sevrow"><span className="sev-pill">{k}</span>
                <svg viewBox="0 0 200 22" className="vbar-svg" role="img" aria-label={`${k}: ${a.severity.active[k] ?? 0} active, ${a.severity.resolved[k] ?? 0} resolved`}>
                  <rect x="0" y="1" width={((a.severity.active[k] ?? 0) / maxSev) * 190} height="8" rx="3" fill={C.bad} /><rect x="0" y="12" width={((a.severity.resolved[k] ?? 0) / maxSev) * 190} height="8" rx="3" fill={C.pass} />
                </svg><span className="small">{a.severity.active[k] ?? 0} active · {a.severity.resolved[k] ?? 0} resolved</span></div>))}
          </div>

          <div className="panel an-wide" role="group" aria-labelledby="an-t"><h3 id="an-t">Security events over time</h3><Timeline a={a} /></div>

          <div className="panel an-wide" role="group" aria-labelledby="an-c"><h3 id="an-c">Before and after remediation</h3>
            {a.compare ? <div className="cmp">{[a.compare.before, a.compare.breach, a.compare.after].map((s, i) => s ? <Side key={i} s={s} /> : <div key={i} className="side side-wait"><strong>{['Before the change', 'After the change', 'After the fix'][i]}</strong><span className="small muted">not run yet</span></div>)}</div> : <p className="small muted">Waiting for the baseline.</p>}
          </div>
        </div>
      )}
    </section>
  );
}

function bars(total: number, parts: [number, string][]) { let x = 0; const out = []; for (const [n, c] of parts) { if (!n || !total) continue; const w = (n / total) * 300; out.push(<rect key={c} x={x} y="0" width={Math.max(2, w - 1)} height="16" rx="3" fill={c} />); x += w; } return out; }
function Kpi({ label, value, hint, tone }: { label: string; value: number; hint: string; tone?: 'bad' | 'ok' }) { return <div className={`kpi${tone ? ' kpi-' + tone : ''}`}><span className="kpi-v">{value}</span><span className="kpi-l">{label}</span><span className="kpi-h small muted">{hint}</span></div>; }
function Side({ s }: { s: Side }) {
  const bad = s.confirmed > 0 || s.forbidden > 0; const ok = !bad && (s.exit === 0);
  return <div className={`side ${bad ? 'side-bad' : ok ? 'side-ok' : ''}`} data-side={s.label}><strong>{s.label}</strong>
    <dl><div><dt>Checks passed</dt><dd>{s.pass} / {s.checks}</dd></div><div><dt>Confirmed BOPLA</dt><dd>{s.confirmed}</dd></div><div><dt>Forbidden fields returned</dt><dd>{s.forbidden}</dd></div><div><dt>Agent exit code</dt><dd>{s.exit ?? '—'}</dd></div><div><dt>Active findings</dt><dd>{s.activeFindings ?? '—'}</dd></div></dl></div>;
}

function Timeline({ a }: { a: ReturnType<typeof analyticsFor> }) {
  const { events, findings, spanMs } = a.timeline; const Wd = 600, Ht = 140, L = 28, R = 10, T = 12, B = 34;
  const x = (t: number) => L + (t / spanMs) * (Wd - L - R); const maxF = Math.max(1, ...findings.map((f) => f.active)); const y = (v: number) => Ht - B - (v / maxF) * (Ht - B - T);
  let d = ''; findings.forEach((p, i) => { d += `${i ? 'L' : 'M'}${x(p.t)} ${y(i ? findings[i - 1]!.active : p.active)} L${x(p.t)} ${y(p.active)} `; });
  return (
    <div>
      <svg viewBox={`0 0 ${Wd} ${Ht}`} className="timeline" role="img" aria-label={`Timeline of ${events.length} events over ${(spanMs / 1000).toFixed(1)} seconds. Active findings reached ${Math.max(0, ...findings.map((f) => f.active))}.`}>
        <line x1={L} y1={Ht - B} x2={Wd - R} y2={Ht - B} stroke="#33477a" /><line x1={L} y1={T} x2={L} y2={Ht - B} stroke="#33477a" />
        <text x="4" y={y(0) + 4} className="axis">0</text><text x="4" y={y(maxF) + 4} className="axis">{maxF}</text><text x={Wd - R} y={Ht - 3} textAnchor="end" className="axis">{(spanMs / 1000).toFixed(1)} s</text><text x={L} y={Ht - 3} className="axis">0 s</text>
        {findings.map((p) => <line key={p.stageId} x1={x(p.t)} x2={x(p.t)} y1={T} y2={Ht - B} stroke="#26345a" strokeDasharray="2 4" />)}
        {d && <path d={d} fill="none" stroke="#ff6b7a" strokeWidth="2" />}
        {findings.map((p, i) => <circle key={p.stageId} cx={x(p.t)} cy={y(p.active)} r="4" fill={p.carried ? '#0a1020' : '#ff6b7a'} stroke="#ff6b7a"><title>{`Stage ${i + 1} (${p.stageId}): ${p.active} active finding${p.active === 1 ? '' : 's'}${p.carried ? ' (unchanged; this stage does not report findings)' : ''}`}</title></circle>)}
        {events.map((e) => <circle key={e.t + e.msg} cx={x(e.t)} cy={Ht - B + 10} r="2.8" fill={LEVEL_C[e.level]}><title>{`${e.actor}: ${e.msg}`}</title></circle>)}
      </svg>
      <ul className="legend legend-sm"><li><span style={{ background: '#ff6b7a' }} />Active findings after each stage (hollow = unchanged by that stage)</li><li><span style={{ background: C.bad }} />fail event</li><li><span style={{ background: C.pass }} />ok event</li><li><span style={{ background: C.sim }} />simulated step</li><li><span style={{ background: C.info }} />info</li></ul>
    </div>
  );
}
