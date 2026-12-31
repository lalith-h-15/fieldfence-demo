import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { DemoError, demoApi } from './demoApi';
import type { DemoEvent, Finding, Manifest, Stage } from './demoApi';
import { Term } from './glossary';
import { AnalyticsSection } from './AnalyticsSection';
import { TopologySection } from './TopologySection';
import { ChangeView, EventLog, ExplainerPanel, FindingsPanel, PipelinePanel, RequestViewer, StageRail } from './panels';

type Phase = 'idle' | 'starting' | 'live' | 'error';
const FEATURED = 'student-self';
const STEP_DELAY_MS = 2800;

export function Demo() {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [err, setErr] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  const [events, setEvents] = useState<DemoEvent[]>([]);
  const [complete, setComplete] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [busy, setBusy] = useState(false);
  const [focus, setFocus] = useState(0);
  const [follow, setFollow] = useState(true);
  const [sel, setSel] = useState(FEATURED);
  const runRef = useRef<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    demoApi.manifest(ac.signal).then(setManifest).catch((e: unknown) => { if ((e as Error).name === 'AbortError') return; if (e instanceof DemoError && e.code === 'DEMO_DISABLED') setDisabled(true); else setErr('Cannot reach the FieldFence server.'); });
    return () => ac.abort();
  }, []);

  // Free the server-side run when the visitor leaves (best effort; the server also expires idle runs).
  useEffect(() => {
    const bye = () => { if (runRef.current) void demoApi.reset(runRef.current, true).catch(() => undefined); };
    window.addEventListener('pagehide', bye);
    return () => { window.removeEventListener('pagehide', bye); bye(); };
  }, []);

  const clear = () => { setStages([]); setEvents([]); setComplete(false); setFocus(0); setFollow(true); setSel(FEATURED); setErr(null); };

  const start = useCallback(async () => {
    const old = runRef.current; runRef.current = null;
    if (old) await demoApi.reset(old).catch(() => undefined);
    clear(); setPhase('starting'); setPlaying(true);
    try {
      const r = await demoApi.start();
      runRef.current = r.run.id; setRunId(r.run.id); setEvents(r.run.events); setPhase('live');
    } catch (e) { setPhase('error'); setErr(e instanceof DemoError ? e.message : 'Could not start the demo.'); }
  }, []);

  const advance = useCallback(async () => {
    const id = runRef.current; if (!id) return;
    setBusy(true);
    try {
      const r = await demoApi.advance(id);
      setStages((s) => { const n = [...s, r.stage]; if (follow) setFocus(n.length - 1); return n; });
      setEvents((e) => [...e, ...r.events]); setComplete(r.complete);
    } catch (e) {
      setPlaying(false);
      if (e instanceof DemoError && e.status === 404) { setErr('This demo session expired. Replay to start a fresh one.'); setPhase('error'); }
      else if (e instanceof DemoError && e.status === 429) setErr(e.message);
      else { setErr(e instanceof DemoError ? e.message : 'A stage failed.'); setPhase('error'); }
    } finally { setBusy(false); }
  }, [follow]);

  useEffect(() => {
    if (phase !== 'live' || !playing || busy || complete || !runId) return;
    const t = setTimeout(() => { void advance(); }, stages.length === 0 ? 900 : STEP_DELAY_MS);
    return () => clearTimeout(t);
  }, [phase, playing, busy, complete, runId, stages.length, advance]);

  // ------------------------------------------------------------------ derived view state
  const stage = stages[focus];
  const scanAt = useMemo(() => { for (let i = Math.min(focus, stages.length - 1); i >= 0; i--) if (stages[i]!.kind === 'scan') return stages[i]!; return undefined; }, [stages, focus]);
  const failed = useMemo(() => { const s = new Set<number>(); stages.forEach((x, i) => { if ((x.kind === 'scan' && (x.exit_code ?? 0) !== 0) || (x.kind === 'gate' && x.status === 'failed') || (x.kind === 'findings' && (x.findings?.length ?? 0) > 0)) s.add(i); }); return s; }, [stages]);
  const activeFindings: Finding[] = stage && focus >= 3 && focus < 6 ? stages[3]?.findings ?? [] : [];
  const resolved: Finding[] = stage && focus >= 6 ? stages[6]?.resolved ?? [] : [];
  const gateStage = focus >= 6 ? stages[6] : focus >= 4 ? stages[4] : undefined;
  const nodes = gateStage ? (gateStage.kind === 'gate' ? gateStage.pipeline ?? null : gateStage.gate?.pipeline ?? null) : null;
  const exit = gateStage ? (gateStage.kind === 'gate' ? gateStage.exit_code ?? null : gateStage.exit_code ?? null) : null;
  const total = manifest?.stages.length ?? 7;
  const nextIdx = complete ? null : stages.length;
  const checks = scanAt?.results ?? [];
  const featured = checks.find((c) => c.endpoint_id === sel) ?? checks.find((c) => c.endpoint_id === FEATURED) ?? checks[0];
  const status = phase !== 'live' ? '' : complete ? 'Finished' : busy ? `Running stage ${stages.length + 1} of ${total}…` : playing ? `Next stage in a moment (${stages.length + 1} of ${total})` : `Paused after stage ${stages.length} of ${total}`;

  // ------------------------------------------------------------------ before the run
  if (phase === 'idle' || phase === 'starting' || (phase === 'error' && stages.length === 0 && !runId)) {
    return (
      <main id="main" className="demo demo-intro" tabIndex={-1}>
        <section className="intro-card">
          <p className="eyebrow">Interactive demo</p>
          <h1>Watch a real API leak a field, then watch FieldFence stop it.</h1>
          <p className="lead">In about 20 seconds you will see a student API change by one line, the <Term k="agent">FieldFence agent</Term> catch it against a <Term k="policy">policy</Term>, a <Term k="gate">CI gate</Term> turn red, and the fix turn it green.</p>
          {err && <p role="alert" className="state-error">{err}</p>}
          {disabled ? <p role="status" className="state-error">The public demo is turned off on this server.</p> : (
            <button type="button" className="cta" onClick={() => void start()} disabled={phase === 'starting'}>{phase === 'starting' ? 'Creating your private demo environment…' : 'START INTERACTIVE DEMO'}</button>
          )}
          <p className="small muted">No login. Your run is private and isolated; it is deleted when you leave.</p>
        </section>
        <Disclosure manifest={manifest} />
        <p className="back"><Link to="/">← Back to overview</Link></p>
      </main>
    );
  }

  return (
    <main id="main" className="demo" tabIndex={-1}>
      <header className="demo-top">
        <div>
          <p className="eyebrow">Interactive demo · live run</p>
          <h1>{stage ? stage.title : 'Starting…'}</h1>
        </div>
        <div className="badges" aria-label="What is real in this run">
          <span className="tag tag-real">Real: API, agent, policy, backend verification</span>
          <span className="tag tag-sim">Simulated: pull request &amp; CI pipeline</span>
        </div>
      </header>

      <StageRail stages={manifest?.stages ?? FALLBACK_STAGES} done={stages.length} current={nextIdx} focus={focus} failedIdx={failed} onFocus={(i) => { setFocus(i); setFollow(i === stages.length - 1); }} />

      {err && <p role="alert" className="state-error">{err} {phase === 'error' && <button type="button" className="link-btn" onClick={() => void start()}>Replay</button>}</p>}

      <TopologySection stages={stages} focus={focus} events={events} busy={busy} />

      <div className="grid">
        <div className="col-main">
          <section className="panel stage-card" aria-live="polite">
            {stage ? (
              <>
                <div className="stage-meta"><span className="stage-n">Stage {stage.index + 1} of {total}</span><span className={`tag ${stage.simulated ? 'tag-sim' : 'tag-real'}`}>{stage.simulated ? 'contains a simulated step' : 'real execution'}</span></div>
                <p className="narr">{narrate(stage, stages)}</p>
              </>
            ) : <p className="narr">{phase === 'live' ? 'Your private environment is ready. The first stage starts automatically…' : 'Starting…'}</p>}
          </section>
          {stage && (stage.kind === 'change' ? <ChangeView s={stage} /> : checks.length > 0 ? <RequestViewer checks={checks} selected={featured?.endpoint_id ?? FEATURED} onSelect={setSel} /> : null)}
          {complete && stages.length === total && <Summary stages={stages} onReplay={() => void start()} />}
        </div>
        <aside className="col-side" aria-label="Analysis panels">
          <FindingsPanel active={activeFindings} resolved={resolved} atFinding={stage?.id === 'finding'} />
          <ExplainerPanel check={featured} stageId={stage?.id ?? 'baseline'} />
          <PipelinePanel nodes={nodes ?? null} exit={exit} simulated />
        </aside>
      </div>
      <AnalyticsSection stages={stages} events={events} />
      <EventLog events={events} />

      <div className="controls" role="toolbar" aria-label="Demo controls">
        <button type="button" onClick={() => setPlaying((p) => !p)} disabled={complete || phase !== 'live'} aria-pressed={!playing}>{playing ? '⏸ Pause' : '▶ Resume'}</button>
        <button type="button" onClick={() => void advance()} disabled={playing || busy || complete || phase !== 'live'}>Step ▸</button>
        <button type="button" onClick={() => void start()} disabled={busy}>↺ Replay</button>
        <span className="status" role="status">{status}</span>
        <Link className="ctl-link" to="/">Overview</Link>
      </div>
    </main>
  );
}

const FALLBACK_STAGES = ['Clean baseline', 'A developer adds one line', 'FieldFence checks the new response', 'Confirmed BOPLA', 'The CI gate fails', 'The field is removed', 'Re-check and green gate'].map((title, i) => ({ id: String(i), title, simulated: [1, 4, 5].includes(i) }));

function Disclosure({ manifest }: { manifest: Manifest | null }) {
  if (!manifest) return null;
  return (
    <section className="disclosure" aria-labelledby="disc-h">
      <h2 id="disc-h">What is real, and what is simulated</h2>
      <div className="disc-cols">
        <div><h3 className="ok">Real</h3><ul>{manifest.disclosure.real.map((t) => <li key={t}>{t}</li>)}</ul></div>
        <div><h3 className="sim">Simulated (and labelled when shown)</h3><ul>{manifest.disclosure.simulated.map((t) => <li key={t}>{t}</li>)}</ul></div>
      </div>
      <p className="small muted">{manifest.disclosure.data}</p>
    </section>
  );
}

function narrate(s: Stage, all: Stage[]): React.ReactNode {
  const n = (k: string) => s.counts?.[k] ?? 0;
  switch (s.id) {
    case 'baseline': return <>FieldFence calls the student API 13 times as three <Term k="role">roles</Term> (a student, a faculty member, an admin) and compares every field in every response with the <Term k="policy">policy</Term>. Result: <strong>{n('PASS')} of {s.results?.length ?? 13} checks pass</strong> (<Term k="exit">exit code</Term> {s.exit_code}). This is the safe starting point.</>;
    case 'change': return <>A developer adds one line to the <Term k="serializer">serializer</Term>: <code>out.risk_flag = s.risk_flag</code>. Tests still pass and the page looks identical, because the new field only exists in the JSON. But the student's response now carries an internal flag. <em>(The pull request is simulated; the response below is a real request to the demo API.)</em></>;
    case 'evaluate': return <>FieldFence repeats the same 13 checks. For each field it asks: allowed for this role, forbidden, or unknown? Result: <strong>{n('CONFIRMED_BOPLA')} confirmed breach</strong> and {n('PASS')} passes.</>;
    case 'finding': { const f = s.findings?.[0]; return f ? <>That is a confirmed <Term k="BOPLA">BOPLA</Term>: the policy says role <strong>{f.identity}</strong> must never receive <code>{f.property_path}</code>, and it did. The backend re-verified the agent&apos;s result against the <Term k="frozen">frozen rules</Term> and recorded a <Term k="finding">finding</Term>. Only the field name and a <Term k="fingerprint">fingerprint</Term> were kept, never the value.</> : <>No finding was recorded.</>; }
    case 'gate_fail': return <>A <Term k="gate">CI gate</Term> running FieldFence stops the build here: <Term k="exit">exit code</Term> <strong>{s.exit_code}</strong> fails the check and blocks the merge. <em>(The pipeline is simulated; the exit code is the agent&apos;s real one from stage 3.)</em></>;
    case 'fix': return <>The developer deletes the line. A real request now returns the record without <code>risk_flag</code>. <em>(The code change is simulated.)</em></>;
    case 'recheck': return <>FieldFence runs a third time: <strong>{n('PASS')} of {s.results?.length ?? 13} pass</strong>, exit code <strong>{s.exit_code}</strong>. The finding is <strong>resolved</strong> ({s.backend?.findings_resolved ?? 0} resolved, {s.backend?.findings_active ?? 0} active), the gate is green and the merge is unblocked.</>;
    default: return all.length ? s.summary : s.summary;
  }
}

function Summary({ stages, onReplay }: { stages: Stage[]; onReplay: () => void }) {
  const [b, , e, , g, , r] = stages;
  const ok = (e?.counts?.CONFIRMED_BOPLA ?? 0) > 0 && b?.exit_code === 0 && r?.exit_code === 0;
  return (
    <section className={`summary ${ok ? 'summary-ok' : ''}`} aria-labelledby="sum-h">
      <h2 id="sum-h">{ok ? 'FieldFence caught the leak and verified the fix.' : 'Run finished.'}</h2>
      <ul>
        <li><strong>Before:</strong> {b?.counts?.PASS ?? 0} of {b?.results?.length ?? 13} checks passed (exit {b?.exit_code}).</li>
        <li><strong>After one added line:</strong> {e?.counts?.CONFIRMED_BOPLA ?? 0} confirmed breach (<code>{e?.results?.find((x) => x.breaches.length)?.breaches.join(', ') ?? 'none'}</code>), gate {g?.status} (exit {g?.exit_code}).</li>
        <li><strong>After the fix:</strong> {r?.counts?.PASS ?? 0} of {r?.results?.length ?? 13} passed, exit {r?.exit_code}, findings resolved: {r?.backend?.findings_resolved ?? 0}.</li>
      </ul>
      <p className="small muted">Real detection and verification; simulated pull request and CI pipeline. Nothing here ran on GitHub Actions.</p>
      <div className="summary-actions"><button type="button" className="cta cta-sm" onClick={onReplay}>↺ Replay the demo</button><Link className="btn-ghost" to="/">Back to overview</Link></div>
    </section>
  );
}
