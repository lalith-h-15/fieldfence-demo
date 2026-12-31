import { useEffect, useMemo, useState } from 'react';
import type { DemoEvent, EdgeId, NodeId, Stage } from './demoApi';
import { EDGE_IDS, EDGE_META, NODE_IDS, NODE_META, nodeDetail, topologyFor } from './topology.js';
import type { Tone, Topology as Topo } from './topology.js';

// Layout of the diagram (viewBox units). Only components and flows that exist in this demo are drawn.
const POS: Record<NodeId, { x: number; y: number }> = { identity: { x: 90, y: 215 }, agent: { x: 350, y: 215 }, api: { x: 620, y: 100 }, policy: { x: 620, y: 330 }, backend: { x: 870, y: 330 }, ci: { x: 870, y: 100 } };
const W = 150, H = 66;
const PATH: Record<EdgeId, string> = {
  creds: 'M165 215 L275 215',
  req: 'M395 183 C470 183 480 92 545 92',
  res: 'M545 114 C500 114 485 205 425 205',
  eval: 'M425 227 C485 227 500 322 545 322',
  verdict: 'M545 344 C480 344 470 247 395 247',
  submit: 'M320 248 C320 450 870 450 870 363',
  gate: 'M320 182 C320 -25 870 -25 870 67',
};
const LABEL: Record<EdgeId, { x: number; y: number }> = { creds: { x: 220, y: 203 }, req: { x: 478, y: 118 }, res: { x: 492, y: 178 }, eval: { x: 498, y: 262 }, verdict: { x: 478, y: 312 }, submit: { x: 600, y: 440 }, gate: { x: 600, y: 8 } };
export const TONE_VAR: Record<Tone, string> = { idle: '#3a4a74', normal: '#22d3ee', warn: '#fbbf24', bad: '#ff6b7a', ok: '#34d399' };
const TONE_WORD: Record<Tone, string> = { idle: 'idle', normal: 'normal', warn: 'unexpected property', bad: 'violation', ok: 'verified' };
const wrap = (t: string, n = 25): string[] => { const out: string[] = []; let line = ''; for (const w of t.split(' ')) { if ((line + ' ' + w).trim().length > n) { out.push(line); line = w; } else line = (line + ' ' + w).trim(); } out.push(line); return out.slice(0, 2); };

export function autoNode(t: Topo): NodeId {
  const order: Tone[] = ['bad', 'warn', 'ok', 'normal'];
  for (const tone of order) { const n = NODE_IDS.find((id) => t.nodes[id].active && t.nodes[id].tone === tone); if (n) return n; }
  return 'agent';
}

export function TopologySection({ stages, focus, events, busy }: { stages: Stage[]; focus: number; events: DemoEvent[]; busy: boolean }) {
  const topo = useMemo(() => topologyFor(stages, focus), [stages, focus]);
  const [sel, setSel] = useState<NodeId | null>(null);
  const [view, setView] = useState<'diagram' | 'list'>(() => (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 720px)').matches ? 'list' : 'diagram'));
  const [zoom, setZoom] = useState(1);
  const eff = sel ?? autoNode(topo);
  const detail = useMemo(() => nodeDetail(eff, stages, focus, events), [eff, stages, focus, events]);
  useEffect(() => { /* keep a manual selection only until the run is replayed */ if (stages.length === 0) setSel(null); }, [stages.length]);
  const stage = stages[focus];

  return (
    <section className="topo" aria-labelledby="topo-h">
      <div className="topo-head">
        <div><h2 id="topo-h">LIVE SECURITY TOPOLOGY</h2><p className="small muted topo-sub">The six components of this demo and the flows between them. It is lit only by results and events from the running demo. It is not real network traffic.</p></div>
        <div className="seg" role="group" aria-label="Topology view">
          <button type="button" aria-pressed={view === 'diagram'} onClick={() => setView('diagram')}>Diagram</button>
          <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>Flow list</button>
        </div>
      </div>
      <p className="topo-headline" role="status"><span className={`dot dot-${stage ? topoTone(topo) : 'idle'}`} aria-hidden="true" /> {stage ? `Stage ${stage.index + 1}: ${topo.headline}` : topo.headline}</p>

      <div className="topo-body">
        <div className="topo-main">
          {view === 'diagram' ? (
            <>
              <div className="zoom" role="group" aria-label="Zoom diagram"><button type="button" onClick={() => setZoom((z) => Math.max(0.8, +(z - 0.2).toFixed(1)))} aria-label="Zoom out">−</button><span aria-live="polite">{Math.round(zoom * 100)}%</span><button type="button" onClick={() => setZoom((z) => Math.min(2, +(z + 0.2).toFixed(1)))} aria-label="Zoom in">+</button></div>
              <div className="topo-scroll" tabIndex={0} aria-label="Topology diagram. Scroll or drag to pan.">
                <Diagram topo={topo} sel={eff} onSel={setSel} zoom={zoom} animKey={`${stage?.id ?? 'none'}-${stages.length}`} scanning={busy} />
              </div>
            </>
          ) : <FlowList topo={topo} sel={eff} onSel={setSel} />}
          <Legend />
        </div>
        <NodePanel detail={detail} onFollow={sel ? () => setSel(null) : undefined} topo={topo} />
      </div>
    </section>
  );
}
const topoTone = (t: Topo): Tone => (NODE_IDS.some((id) => t.nodes[id].active && t.nodes[id].tone === 'bad') ? 'bad' : NODE_IDS.some((id) => t.nodes[id].active && t.nodes[id].tone === 'warn') ? 'warn' : NODE_IDS.some((id) => t.nodes[id].active && t.nodes[id].tone === 'ok') ? 'ok' : 'normal');

function Diagram({ topo, sel, onSel, zoom, animKey, scanning }: { topo: Topo; sel: NodeId; onSel: (n: NodeId) => void; zoom: number; animKey: string; scanning: boolean }) {
  const onPath = new Set(topo.path?.edges ?? []); const pathNodes = new Set(topo.path?.steps ?? []);
  const reducedMotion = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const moveFocus = (e: React.KeyboardEvent<SVGGElement>, id: NodeId) => {
    const i = NODE_IDS.indexOf(id);
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % NODE_IDS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + NODE_IDS.length) % NODE_IDS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = NODE_IDS.length - 1;
    if (next >= 0) {
      e.preventDefault();
      const target = e.currentTarget.ownerSVGElement?.querySelector<SVGGElement>(`[data-node="${NODE_IDS[next]}"]`);
      target?.focus();
    }
  };
  return (
    <svg className={`topo-svg${scanning ? ' topo-busy' : ''}`} viewBox="0 -40 960 520" style={{ width: zoom <= 1 ? '100%' : `${Math.round(zoom * 100)}%` }} role="group" aria-label="Security topology diagram">
      <defs>{(['normal', 'warn', 'bad', 'ok', 'idle'] as Tone[]).map((t) => <marker key={t} id={`ah-${t}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill={TONE_VAR[t]} /></marker>)}</defs>
      {EDGE_IDS.map((id) => {
        const e = topo.edges[id]; const hot = onPath.has(id); const m = EDGE_META[id]; const lp = LABEL[id];
        return (
          <g key={id} className={`edge-g edge-${e.tone}${e.active ? ' edge-on' : ''}${hot ? ' edge-path' : ''}`} data-edge={id} data-tone={e.tone} data-active={e.active}
            role="img" aria-label={`${NODE_META[m.from].short} to ${NODE_META[m.to].short}: ${m.label}. ${e.active ? `Active, ${TONE_WORD[e.tone]}.` : 'Idle.'}`}>
            <title>{`${NODE_META[m.from].short} → ${NODE_META[m.to].short}: ${m.label}. ${m.explain}`}</title>
            <path d={PATH[id]} fill="none" stroke={TONE_VAR[e.tone]} strokeWidth={hot ? 4 : e.active ? 3 : 1.6} strokeOpacity={e.active ? 1 : 0.45} markerEnd={`url(#ah-${e.tone})`} strokeDasharray={e.active ? undefined : '4 5'} />
            {(e.active || hot) && <text x={lp.x} y={lp.y} textAnchor="middle" className="edge-l" fill={TONE_VAR[e.tone]}>{m.label}</text>}
            {e.active && scanning && !reducedMotion && [0, 0.45].map((d) => <circle key={`${animKey}-${d}`} className="pkt" r="5.5" fill={TONE_VAR[e.tone]}><animateMotion dur="1.5s" begin={`${d}s`} repeatCount="3" path={PATH[id]} /></circle>)}
          </g>
        );
      })}
      {NODE_IDS.map((id) => {
        const n = topo.nodes[id]; const p = POS[id]; const m = NODE_META[id]; const col = TONE_VAR[n.tone]; const lines = wrap(n.text);
        return (
          <g key={id} className={`node-g node-${n.tone}${n.active ? ' node-on' : ''}${sel === id ? ' node-sel' : ''}${pathNodes.has(id) ? ' node-path' : ''}${id === 'policy' ? ' node-policy' : ''}`} transform={`translate(${p.x - W / 2} ${p.y - H / 2})`} role="button" tabIndex={0} data-node={id} data-tone={n.tone} data-active={n.active}
            aria-label={`${m.name}: ${n.text}. ${TONE_WORD[n.tone]}${n.active ? ', active now' : ''}. Select for details.`} aria-pressed={sel === id}
            onClick={() => onSel(id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSel(id); } else moveFocus(e, id); }}>
            <rect width={W} height={H} rx="14" className="node-box" stroke={id === 'policy' && n.tone === 'normal' ? '#8b5cf6' : col} />
            {id === 'policy' && <rect x="0" y="0" width="5" height={H} rx="2" fill="#8b5cf6" />}
            <circle cx={W - 14} cy="14" r="5" fill={col} className={n.active ? 'led' : ''} />
            <text x="14" y="23" className="node-t">{m.short}</text>
            {lines.map((l, i) => <text key={i} x="14" y={40 + i * 13} className="node-s">{l}</text>)}
            {n.sim && <text x={W - 10} y={H - 8} textAnchor="end" className="node-sim">SIMULATED</text>}
          </g>
        );
      })}
    </svg>
  );
}

function FlowList({ topo, sel, onSel }: { topo: Topo; sel: NodeId; onSel: (n: NodeId) => void }) {
  return (
    <div className="flowlist">
      <ol className="fl-nodes" aria-label="Components">
        {NODE_IDS.map((id) => { const n = topo.nodes[id]; return (
          <li key={id}><button type="button" className={`fl-node fl-${n.tone}${n.active ? ' fl-on' : ''}${sel === id ? ' fl-sel' : ''}`} onClick={() => onSel(id)} aria-pressed={sel === id} data-node={id} data-tone={n.tone} data-active={n.active}>
            <span className="fl-dot" aria-hidden="true" /><span className="fl-body"><strong>{NODE_META[id].name}</strong><span>{n.text}{n.sim ? ' · simulated' : ''}</span></span><span className="fl-state">{n.active ? 'active · ' : ''}{TONE_WORD[n.tone]}</span>
          </button></li>); })}
      </ol>
      <ol className="fl-edges" aria-label="Flows between components">
        {EDGE_IDS.map((id) => { const e = topo.edges[id]; const m = EDGE_META[id]; return (
          <li key={id} className={`fl-edge fl-${e.tone}${e.active ? ' fl-on' : ''}`} data-edge={id} data-tone={e.tone} data-active={e.active}><span className="fl-arrow" aria-hidden="true">{e.active ? '➜' : '→'}</span> <strong>{NODE_META[m.from].short}</strong> to <strong>{NODE_META[m.to].short}</strong>: {m.label}<span className="fl-state"> {e.active ? `active · ${TONE_WORD[e.tone]}` : 'idle'}</span></li>); })}
      </ol>
    </div>
  );
}

function Legend() {
  const items: [string, string][] = [['#22d3ee', 'Normal request or response'], ['#fbbf24', 'Unexpected property'], ['#ff6b7a', 'Confirmed violation'], ['#34d399', 'Remediated and verified'], ['#8b5cf6', 'Policy']];
  return <ul className="legend" aria-label="Legend">{items.map(([c, t]) => <li key={t}><span style={{ background: c }} aria-hidden="true" />{t}</li>)}</ul>;
}

function NodePanel({ detail, onFollow, topo }: { detail: ReturnType<typeof nodeDetail>; onFollow?: () => void; topo: Topo }) {
  return (
    <aside className="node-panel" aria-label={`Details: ${detail.name}`} data-node={detail.id}>
      <div className="np-head"><h3>{detail.name}</h3><span className={`tag ${detail.simulated ? 'tag-sim' : 'tag-real'}`}>{detail.simulated ? 'simulated' : 'real'}</span></div>
      <p className={`np-state np-${detail.tone}`}><span className="dot" aria-hidden="true" /> {detail.state}</p>
      <p className="small">{detail.responsibility}</p>
      {detail.explain && <div className="np-explain" role="note"><strong>Why this is a violation</strong><p className="small">{detail.explain}</p>{topo.path && <p className="small path-line" aria-label="Response path">{topo.path.steps.map((s) => NODE_META[s].short).join(' → ')} · <code>{topo.path.property}</code></p>}</div>}
      <dl className="np-info">{detail.info.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <h4>Findings</h4>
      {detail.findings.length ? detail.findings.map((f) => <p key={f.id} className="np-find"><span className="sev-pill">{f.severity}</span> {f.class.replace('_', ' ')} · <code>{f.property_path}</code> to <strong>{f.identity}</strong></p>) : <p className="small muted">None recorded at this stage.</p>}
      <h4>Events from this component</h4>
      {detail.events.length ? <ul className="np-events">{detail.events.slice(-5).map((e) => <li key={e.seq} className={`log-${e.level}`}><time dateTime={e.t}>{e.t.slice(11, 19)}</time> {e.msg}</li>)}</ul> : <p className="small muted">No events yet.</p>}
      {onFollow && <button type="button" className="link-btn" onClick={onFollow}>Follow the live stage</button>}
    </aside>
  );
}
