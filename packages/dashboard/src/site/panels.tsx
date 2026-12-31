import { useEffect, useRef, useState } from 'react';
import type { Check, DemoEvent, DiffLine, Finding, Observation, PipelineNode, Stage } from './demoApi';
import { Term } from './glossary';

// ------------------------------------------------------------------ stage rail
export function StageRail({ stages, done, current, focus, onFocus, failedIdx }: { stages: { id: string; title: string; simulated: boolean }[]; done: number; current: number | null; focus: number; onFocus: (i: number) => void; failedIdx: Set<number> }) {
  return (
    <ol className="rail" aria-label="Demo stages">
      {stages.map((s, i) => {
        const state = i < done ? (failedIdx.has(i) ? 'bad' : 'done') : i === current ? 'active' : 'todo';
        return (
          <li key={s.id} className={`rail-item rail-${state}${focus === i ? ' rail-focus' : ''}`}>
            <button type="button" disabled={i >= done && i !== current} onClick={() => onFocus(i)} aria-current={focus === i ? 'step' : undefined}>
              <span className="rail-dot" aria-hidden="true">{state === 'done' ? '✓' : state === 'bad' ? '!' : i + 1}</span>
              <span className="rail-title">{s.title}</span>
              {s.simulated && <span className="rail-sim" title="Contains a simulated element">sim</span>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

// ------------------------------------------------------------------ JSON viewer with per-field policy badges
interface Line { depth: number; text: string; path: string; leaf: boolean }
function lines(v: unknown, depth = 0, path = '', key: string | null = null, comma = false, out: Line[] = []): Line[] {
  const k = key === null ? '' : `${JSON.stringify(key)}: `; const c = comma ? ',' : '';
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    const ks = Object.keys(v as object);
    if (!ks.length) { out.push({ depth, text: `${k}{}${c}`, path, leaf: true }); return out; }
    out.push({ depth, text: `${k}{`, path, leaf: false });
    ks.forEach((kk, i) => lines((v as Record<string, unknown>)[kk], depth + 1, path ? `${path}.${kk}` : kk, kk, i < ks.length - 1, out));
    out.push({ depth, text: `}${c}`, path, leaf: false });
  } else if (Array.isArray(v)) {
    if (!v.length) { out.push({ depth, text: `${k}[]${c}`, path, leaf: true }); return out; }
    out.push({ depth, text: `${k}[`, path, leaf: false });
    v.forEach((x, i) => lines(x, depth + 1, `${path}[]`, null, i < v.length - 1, out));
    out.push({ depth, text: `]${c}`, path, leaf: false });
  } else out.push({ depth, text: `${k}${JSON.stringify(v)}${c}`, path, leaf: true });
  return out;
}
const BADGE: Record<string, { t: string; c: string }> = {
  PASS_ALLOWED: { t: 'allowed', c: 'ok' }, ALERT_BREACH: { t: 'FORBIDDEN', c: 'bad' }, ALERT_DRIFT: { t: 'unreviewed', c: 'warn' },
};

export function RequestViewer({ checks, selected, onSelect }: { checks: Check[]; selected: string; onSelect: (id: string) => void }) {
  const c = checks.find((x) => x.endpoint_id === selected) ?? checks[0]!;
  const obs = new Map<string, Observation>(c.observations.map((o) => [o.property_path, o]));
  const body = lines(c.body);
  const bad = c.breaches.length > 0;
  return (
    <div className="viewer">
      <div className="chips" role="group" aria-label="Checks in this run">
        {checks.map((x) => (
          <button key={x.endpoint_id} type="button" className={`chip chip-${x.verdict === 'PASS' ? 'ok' : 'bad'}${x.endpoint_id === c.endpoint_id ? ' chip-on' : ''}`} onClick={() => onSelect(x.endpoint_id)} aria-pressed={x.endpoint_id === c.endpoint_id} title={`${x.identity} ${x.path}`}>
            <span aria-hidden="true">{x.verdict === 'PASS' ? '✓' : '✗'}</span> {x.identity}<span className="chip-path"> {x.path.replace('/api', '')}</span>
          </button>
        ))}
      </div>
      <div className="split">
        <div className="pane">
          <div className="pane-h"><span>Request</span><span className="tag tag-real">real</span></div>
          <pre className="code" aria-label="Request"><span className="m">GET</span> {c.path} HTTP/1.1{'\n'}<span className="h">Authorization:</span> Bearer ••••••••{'\n'}<span className="h">Accept:</span> application/json{'\n\n'}<span className="muted">sent as role <strong>{c.identity}</strong></span></pre>
        </div>
        <div className="pane">
          <div className="pane-h"><span>Response · HTTP {c.http_status ?? '—'}</span><span className={`tag tag-${bad ? 'bad' : 'ok'}`}>{bad ? 'forbidden field returned' : c.verdict === 'PASS' ? 'matches policy' : c.verdict}</span></div>
          <pre className="code json" aria-label="Response body">
            {body.map((l, i) => {
              const o = l.leaf ? obs.get(l.path) : undefined; const b = o ? BADGE[o.decision] : undefined;
              return <span key={i} className={`jl${b?.c === 'bad' ? ' jl-bad' : ''}`}>{'  '.repeat(l.depth)}{l.text}{b && <span className={`badge badge-${b.c}`}>{b.c === 'bad' ? '⚠ ' : ''}{b.t}</span>}{'\n'}</span>;
            })}
          </pre>
        </div>
      </div>
      <p className="verdict-line">
        Verdict <strong className={`v v-${c.verdict === 'PASS' ? 'ok' : 'bad'}`}>{c.verdict}</strong>
        {c.breaches.length > 0 && <> · forbidden field{c.breaches.length > 1 ? 's' : ''}: {c.breaches.map((b) => <code key={b}>{b}</code>)}</>}
        <span className="muted"> · HTTP status matches policy · {c.observations.length} field{c.observations.length === 1 ? '' : 's'} compared</span>
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ change view: code diff + before/after JSON
export function ChangeView({ s }: { s: Stage }) {
  const diff: DiffLine[] = s.json_diff ?? [];
  return (
    <div className="viewer">
      <div className="pane">
        <div className="pane-h"><span>Code change (what the developer did)</span><span className="tag tag-sim">simulated</span></div>
        <pre className="code" aria-label="Code diff">{'// student serializer\n'}{(s.code_diff ?? []).map((l, i) => <span key={i} className={`dl dl-${l.kind}`}>{l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  '}{l.text}{'\n'}</span>)}</pre>
      </div>
      <div className="pane">
        <div className="pane-h"><span>Response to <code>GET {s.request?.path}</code> as {s.request?.identity}: before → after</span><span className="tag tag-real">real response</span></div>
        <pre className="code json" aria-label="Before and after JSON">
          {diff.map((l, i) => <span key={i} className={`dl dl-${l.kind === 'added' ? 'add' : l.kind === 'removed' ? 'del' : 'ctx'}`}>{l.kind === 'added' ? '+ ' : l.kind === 'removed' ? '- ' : '  '}{'  '.repeat(l.depth)}{l.text}{'\n'}</span>)}
        </pre>
      </div>
      <p className="verdict-line">{(s.added?.length ?? 0) > 0 ? <>New property in the response: {s.added!.map((a) => <code key={a}>{a}</code>)}. Nothing crashed and the page looks the same: the field is only visible in the network response.</> : (s.removed?.length ?? 0) > 0 ? <>Property removed from the response: {s.removed!.map((a) => <code key={a}>{a}</code>)}.</> : 'The response did not change.'}</p>
    </div>
  );
}

// ------------------------------------------------------------------ findings + explainer + pipeline
export function FindingsPanel({ active, resolved, atFinding }: { active: Finding[]; resolved: Finding[]; atFinding: boolean }) {
  const none = !active.length && !resolved.length;
  return (
    <section className="panel" aria-labelledby="p-find">
      <h3 id="p-find">Security findings</h3>
      {none && <p className="empty">No findings yet. They appear when FieldFence sees a forbidden field.</p>}
      {active.map((f) => (
        <article key={f.id} className="finding finding-bad">
          <div className="finding-top"><span className="sev">⚠ {f.class.replace('_', ' ')}</span><span className="sev-pill">{f.severity}</span></div>
          <p className="finding-main">Role <strong>{f.identity}</strong> received <code>{f.property_path}</code> from <code>GET {f.path}</code></p>
          <p className="muted">{f.explanation}</p>
          {atFinding && f.evidence && <p className="muted small">Evidence kept: a keyed <Term k="fingerprint">fingerprint</Term> and the field name. The value itself never left the agent.</p>}
        </article>
      ))}
      {resolved.map((f) => (
        <article key={'r' + f.id} className="finding finding-ok">
          <div className="finding-top"><span className="sev sev-ok">✓ Resolved</span><span className="sev-pill sev-pill-ok">{f.class.replace('_', ' ')}</span></div>
          <p className="finding-main"><code>{f.property_path}</code> is no longer returned to <strong>{f.identity}</strong>.</p>
        </article>
      ))}
    </section>
  );
}

export function ExplainerPanel({ check, stageId }: { check: Check | undefined; stageId: string }) {
  const rows = check?.observations ?? [];
  const allowed = rows.filter((o) => o.policy_state === 'ALLOWED' && o.presence === 'PRESENT');
  const denied = rows.filter((o) => o.policy_state === 'EXPLICITLY_DENIED');
  return (
    <section className="panel" aria-labelledby="p-expl">
      <h3 id="p-expl">What is <Term k="BOPLA">BOPLA</Term>?</h3>
      <p className="small">You are allowed to open your own student record. But that does not mean every <Term k="property">property</Term> of it is yours to see. A <Term k="role">role</Term>-aware API must leave some out.</p>
      {check && (
        <div className="policy" aria-label={`Policy for ${check.identity} on ${check.path}`}>
          <div className="policy-h">Policy for <strong>{check.identity}</strong> on <code>{check.path}</code></div>
          <div className="policy-cols">
            <div><div className="policy-t ok">Allowed ({allowed.length})</div>{allowed.length ? allowed.map((o) => <code key={o.property_path} className="pill pill-ok">{o.property_path}</code>) : <span className="muted">—</span>}</div>
            <div><div className="policy-t bad">Must never appear ({denied.length})</div>{denied.map((o) => <code key={o.property_path} className={`pill pill-bad${o.presence === 'PRESENT' ? ' pill-hit' : ''}`}>{o.property_path}{o.presence === 'PRESENT' ? ' ← returned!' : ''}</code>)}</div>
          </div>
        </div>
      )}
      <p className="small muted">{stageId === 'baseline' ? 'Right now every forbidden field is absent. That is what FieldFence verifies.' : stageId === 'recheck' ? 'The forbidden field is absent again, so the check passes.' : 'FieldFence needs no guesswork: a field on the deny list that shows up is a confirmed breach.'}</p>
    </section>
  );
}

const STATE_ICON: Record<string, string> = { passed: '✓', failed: '✗', blocked: '⛔', skipped: '–', idle: '○' };
export function PipelinePanel({ nodes, exit, simulated }: { nodes: PipelineNode[] | null; exit: number | null; simulated: boolean }) {
  const idle = ['Checkout code', 'Install dependencies', 'Build and unit tests', 'FieldFence authorization check', 'Merge allowed?'].map((label, i) => ({ id: String(i), label, real: i === 3, state: 'idle' as const, detail: '' }));
  const list = (nodes ?? idle) as { id: string; label: string; real: boolean; state: string; detail: string }[];
  return (
    <section className="panel" aria-labelledby="p-ci">
      <div className="panel-head"><h3 id="p-ci">CI pipeline</h3>{simulated && <span className="tag tag-sim">simulated pipeline</span>}</div>
      <ol className="pipe">
        {list.map((n) => (
          <li key={n.id} className={`pipe-node pipe-${n.state}${n.real ? ' pipe-real' : ''}`}>
            <span className="pipe-ic" aria-hidden="true">{STATE_ICON[n.state] ?? '○'}</span>
            <span className="pipe-l">{n.label}<span className="sr-only"> — {n.state}</span></span>
            {n.real && n.state !== 'idle' && <span className="tag tag-real">real exit {exit}</span>}
          </li>
        ))}
      </ol>
      <p className="small muted">{nodes ? 'Local rehearsal. This is NOT GitHub Actions: no external CI ran. The FieldFence step shows the agent\'s real exit code.' : 'Waiting for a code change to check.'}</p>
    </section>
  );
}

// ------------------------------------------------------------------ event log
export function EventLog({ events }: { events: DemoEvent[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const b = box.current; if (b) b.scrollTop = b.scrollHeight; }, [events.length]);
  const [open, setOpen] = useState(true);
  return (
    <section className="panel log-panel" aria-labelledby="p-log">
      <div className="panel-head"><h3 id="p-log">Activity log</h3><button type="button" className="link-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? 'Hide' : 'Show'}</button></div>
      {open && (
        <div className="log" ref={box} role="log" aria-live="polite" tabIndex={0} aria-label="Activity log">
          {events.length === 0 && <div className="log-line muted">Waiting to start…</div>}
          {events.map((e) => (
            <div key={e.seq} className={`log-line log-${e.level}`}>
              <time dateTime={e.t}>{e.t.slice(11, 19)}</time><span className="log-lvl">{e.level === 'sim' ? 'SIM' : e.level === 'ok' ? 'OK' : e.level === 'fail' ? 'FAIL' : 'INFO'}</span><span>{e.msg}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
