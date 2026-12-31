// Pure derivation of the topology state from the demo run's REAL stage payloads and events.
// Nothing here is timer-driven: a node or edge is lit only because a stage result (or an event the server logged) says so.
import type { Check, DemoEvent, EdgeId, Finding, NodeId, Stage } from './demoApi.js';

export type Tone = 'idle' | 'normal' | 'warn' | 'bad' | 'ok';
export const NODE_IDS: NodeId[] = ['identity', 'agent', 'api', 'policy', 'backend', 'ci'];
export const EDGE_IDS: EdgeId[] = ['creds', 'req', 'res', 'eval', 'verdict', 'submit', 'gate'];

export const NODE_META: Record<NodeId, { name: string; short: string; role: string; real: boolean; responsibility: string }> = {
  identity: { name: 'User identities', short: 'Identities', role: 'client', real: true, responsibility: 'The three test identities FieldFence acts as: student s101, faculty faculty_a and admin admin1. Each has a random per-run credential held by the agent; nothing is shown here.' },
  agent: { name: 'FieldFence agent', short: 'Agent', role: 'client', real: true, responsibility: 'Sends the read-only GET requests as each identity, hands every response to the policy engine, submits the result to the backend and returns an exit code.' },
  api: { name: 'Student API (target)', short: 'Student API', role: 'target', real: true, responsibility: 'The API under test: a private demo server on a loopback port that exists only for this run. Its serializer decides which fields each response contains.' },
  policy: { name: 'Policy engine', short: 'Policy', role: 'engine', real: true, responsibility: 'The frozen Revision 2.3.5 rule engine plus the demo policy. It runs inside the agent process and labels every field allowed, forbidden or unknown. No AI makes this decision.' },
  backend: { name: 'Backend ingestion', short: 'Backend', role: 'backend', real: true, responsibility: 'Re-checks the agent\'s verdicts against the same frozen rules, stores the run in this demo\'s private in-memory database and creates or resolves findings.' },
  ci: { name: 'CI security gate', short: 'CI gate', role: 'gate', real: false, responsibility: 'Blocks a merge when the agent exits non-zero. SIMULATED here: the pipeline graph is a local rehearsal, but the exit code it reacts to is the agent\'s real one.' },
};

export const EDGE_META: Record<EdgeId, { from: NodeId; to: NodeId; label: string; explain: string }> = {
  creds: { from: 'identity', to: 'agent', label: 'role credential', explain: 'The agent picks the credential of the identity it is acting as.' },
  req: { from: 'agent', to: 'api', label: 'GET request', explain: 'A real HTTP GET to the demo API, as one of the identities.' },
  res: { from: 'api', to: 'agent', label: 'JSON response', explain: 'The real response body the API returned.' },
  eval: { from: 'agent', to: 'policy', label: 'response vs policy', explain: 'Every field of the response is compared with that role\'s policy.' },
  verdict: { from: 'policy', to: 'agent', label: 'verdict', explain: 'PASS, DRIFT or CONFIRMED_BOPLA for each check.' },
  submit: { from: 'agent', to: 'backend', label: 'submit result', explain: 'The result (field names and a keyed fingerprint, never values) goes to the backend, which re-verifies it.' },
  gate: { from: 'agent', to: 'ci', label: 'exit code', explain: 'The agent\'s exit code (0 clean, 1 finding) is what a CI gate reacts to. The pipeline itself is simulated.' },
};

export interface NodeState { id: NodeId; tone: Tone; active: boolean; text: string; sim: boolean }
export interface EdgeState { id: EdgeId; tone: Tone; active: boolean }
export interface ResponsePath { identity: string; endpoint: string; property: string; policyState: string; steps: NodeId[]; edges: EdgeId[]; reason: string }
export interface Topology { stageId: string | null; nodes: Record<NodeId, NodeState>; edges: Record<EdgeId, EdgeState>; headline: string; path: ResponsePath | null }

const scanOf = (stages: Stage[], focus: number): Stage | undefined => { for (let i = Math.min(focus, stages.length - 1); i >= 0; i--) if (stages[i]!.kind === 'scan') return stages[i]; return undefined; };
const bad = (s: Stage | undefined) => !!s && ((s.counts?.CONFIRMED_BOPLA ?? 0) > 0 || (s.exit_code ?? 0) === 1);
export const breachChecks = (s: Stage | undefined): Check[] => (s?.results ?? []).filter((c) => c.breaches.length > 0);

export function topologyFor(stages: Stage[], focus: number): Topology {
  const nodes = {} as Record<NodeId, NodeState>; const edges = {} as Record<EdgeId, EdgeState>;
  for (const id of NODE_IDS) nodes[id] = { id, tone: 'idle', active: false, text: 'not involved yet', sim: !NODE_META[id].real };
  for (const id of EDGE_IDS) edges[id] = { id, tone: 'idle', active: false };
  const f = focus < 0 ? undefined : stages[focus];
  if (!f) return { stageId: null, nodes, edges, headline: 'Waiting for the first stage…', path: null };

  // Persistent state derived from every stage up to the focus (so an unfixed regression stays visible).
  const upto = stages.slice(0, focus + 1);
  let regressed = false; let gateTone: Tone = 'idle'; let backendTone: Tone = 'idle'; let backendText = 'no run received';
  for (const s of upto) {
    if (s.kind === 'change') regressed = (s.added?.length ?? 0) > 0 ? true : (s.removed?.length ?? 0) > 0 ? false : regressed;
    if (s.kind === 'scan') { backendTone = bad(s) ? 'bad' : (s.counts?.DRIFT ?? 0) > 0 ? 'warn' : upto.some((x) => bad(x) && x.index < s.index) ? 'ok' : 'normal'; backendText = `run verified · ${s.counts?.PASS ?? 0} PASS`; if (s.backend?.findings_resolved) backendText += ` · ${s.backend.findings_resolved} finding resolved`; if (bad(s)) backendText = `run verified · ${s.counts?.CONFIRMED_BOPLA ?? 0} confirmed`; }
    if (s.kind === 'findings') { backendTone = (s.findings?.length ?? 0) > 0 ? 'bad' : backendTone; if (s.findings?.length) backendText = `${s.findings.length} active finding`; }
    if (s.kind === 'gate') { gateTone = s.status === 'failed' ? 'bad' : 'ok'; }
    if (s.kind === 'scan' && s.gate) gateTone = s.gate.status === 'failed' ? 'bad' : 'ok';
  }
  nodes.api.tone = regressed ? 'warn' : upto.some((s) => s.kind === 'change') ? 'ok' : 'normal';
  nodes.api.text = regressed ? 'serializer returns an extra field' : 'response matches the baseline';
  nodes.backend.tone = backendTone; nodes.backend.text = backendText;
  nodes.ci.tone = gateTone; nodes.ci.text = gateTone === 'idle' ? 'no pipeline run yet' : gateTone === 'bad' ? 'merge blocked (exit non-zero)' : 'merge allowed (exit 0)';
  const touched = (id: NodeId) => { if (nodes[id].tone === 'idle') nodes[id].tone = 'normal'; };
  const on = (n: NodeId[], e: EdgeId[], tone: Tone, nodeTone?: Partial<Record<NodeId, Tone>>) => {
    for (const id of n) { nodes[id].active = true; touched(id); nodes[id].tone = nodeTone?.[id] ?? nodes[id].tone; }
    for (const id of e) edges[id] = { id, tone, active: true };
  };

  let headline = f.title; let path: ResponsePath | null = null;
  if (f.kind === 'scan') {
    const prevBad = upto.some((x) => x.kind === 'scan' && x.index < f.index && bad(x));
    const b = bad(f); const drift = (f.counts?.DRIFT ?? 0) > 0;
    const tone: Tone = b ? 'bad' : drift ? 'warn' : prevBad ? 'ok' : 'normal';
    on(['identity', 'agent', 'api', 'policy', 'backend'], ['creds', 'req'], 'normal');
    on([], ['res', 'eval', 'verdict', 'submit'], tone);
    nodes.agent.tone = 'normal'; nodes.identity.tone = 'normal';
    nodes.api.tone = b ? 'bad' : regressed ? 'warn' : nodes.api.tone; nodes.policy.tone = tone; nodes.backend.tone = tone;
    nodes.identity.text = `${new Set((f.results ?? []).map((r) => r.identity)).size} identities used`;
    nodes.agent.text = `${f.results?.length ?? 0} checks · exit ${f.exit_code}`;
    nodes.api.text = b ? `returned a forbidden field` : `${f.results?.length ?? 0} responses served`;
    nodes.policy.text = `${f.counts?.PASS ?? 0} PASS · ${f.counts?.DRIFT ?? 0} DRIFT · ${f.counts?.CONFIRMED_BOPLA ?? 0} CONFIRMED`;
    if (f.gate) { on(['ci'], ['gate'], f.gate.status === 'failed' ? 'bad' : 'ok'); nodes.ci.tone = f.gate.status === 'failed' ? 'bad' : 'ok'; }
    if (b) { const c = breachChecks(f)[0]; if (c) path = pathFor(c); }
    headline = b ? `${f.counts?.CONFIRMED_BOPLA} forbidden field returned` : prevBad ? 'Clean again after the fix' : 'All responses match the policy';
  } else if (f.kind === 'change') {
    const added = (f.added?.length ?? 0) > 0;
    on(['agent', 'api'], ['req'], 'normal'); on([], ['res'], added ? 'warn' : 'ok');
    nodes.api.tone = added ? 'warn' : 'ok'; nodes.api.text = added ? `unexpected property: ${f.added!.join(', ')}` : `removed: ${(f.removed ?? []).join(', ')}`; nodes.agent.text = 'one probe request';
    headline = added ? `Unexpected property in the response: ${f.added!.join(', ')}` : 'The extra property is gone from the response';
  } else if (f.kind === 'findings') {
    const n = f.findings?.length ?? 0; const sc = scanOf(stages, focus);
    on(['backend'], ['submit'], n ? 'bad' : 'ok'); nodes.backend.tone = n ? 'bad' : 'ok'; nodes.backend.text = n ? `${n} active finding recorded` : 'no findings'; nodes.policy.tone = n ? 'bad' : nodes.policy.tone; if (nodes.policy.tone === 'idle') nodes.policy.tone = 'normal';
    nodes.api.tone = n ? 'bad' : nodes.api.tone; nodes.agent.tone = nodes.agent.tone === 'idle' ? 'normal' : nodes.agent.tone;
    const c = breachChecks(sc)[0]; if (n && c) path = pathFor(c);
    headline = n ? `Backend recorded ${n} confirmed finding` : 'No findings';
  } else if (f.kind === 'gate') {
    const failed = f.status === 'failed';
    on(['agent', 'ci'], ['gate'], failed ? 'bad' : 'ok'); nodes.ci.tone = failed ? 'bad' : 'ok'; nodes.ci.text = failed ? `merge blocked · exit ${f.exit_code}` : `merge allowed · exit ${f.exit_code}`; nodes.agent.text = `exit code ${f.exit_code}`;
    const c = breachChecks(scanOf(stages, focus))[0]; if (failed && c) path = pathFor(c);
    headline = failed ? `CI gate failed on exit code ${f.exit_code}` : 'CI gate passed';
  }
  if (nodes.agent.tone === 'idle') nodes.agent.tone = 'normal';
  // Inactive components keep a factual line from the most recent scan instead of "not involved".
  const last = scanOf(stages, focus);
  if (last) {
    const lt: Partial<Record<NodeId, string>> = { identity: `${new Set((last.results ?? []).map((r) => r.identity)).size} identities used`, agent: `last scan: ${last.results?.length ?? 0} checks, exit ${last.exit_code}`, policy: `last scan: ${last.counts?.PASS ?? 0} PASS · ${last.counts?.CONFIRMED_BOPLA ?? 0} CONFIRMED`, api: nodes.api.text };
    for (const id of NODE_IDS) if (!nodes[id].active && nodes[id].text === 'not involved yet' && lt[id]) nodes[id].text = lt[id]!;
  }
  return { stageId: f.id, nodes, edges, headline, path };
}

function pathFor(c: Check): ResponsePath {
  const prop = c.breaches[0]!; const o = c.observations.find((x) => x.property_path === prop);
  return { identity: c.identity, endpoint: c.path, property: prop, policyState: o?.policy_state ?? 'EXPLICITLY_DENIED', steps: ['api', 'agent', 'policy', 'backend'], edges: ['res', 'eval', 'verdict', 'submit'],
    reason: `The policy for role ${c.identity} on ${c.path} lists ${prop} as ${o?.policy_state ?? 'EXPLICITLY_DENIED'}. The response contained it (presence: ${o?.presence ?? 'PRESENT'}), and the frozen rule "denied + present = confirmed breach" applies.` };
}

export interface NodeDetail { id: NodeId; name: string; responsibility: string; state: string; tone: Tone; simulated: boolean; info: [string, string][]; events: DemoEvent[]; findings: Finding[]; explain: string | null }

export function nodeDetail(id: NodeId, stages: Stage[], focus: number, events: DemoEvent[]): NodeDetail {
  const t = topologyFor(stages, focus); const n = t.nodes[id]; const m = NODE_META[id];
  const stageIds = new Set(stages.slice(0, focus + 1).map((s) => s.id));
  const evs = events.filter((e) => e.actor === id && stageIds.has(e.stage));
  const scan = scanOf(stages, focus); const info: [string, string][] = [];
  const featured = scan?.results?.find((c) => c.endpoint_id === 'student-self');
  if (id === 'identity') { for (const who of [...new Set((scan?.results ?? []).map((r) => r.identity))]) info.push([who, `${(scan!.results ?? []).filter((r) => r.identity === who).length} checks`]); info.push(['credentials', 'random per run, never displayed']); }
  if (id === 'agent') { info.push(['requests this scan', String(scan?.results?.length ?? 0)]); info.push(['exit code', scan ? String(scan.exit_code) : '—']); info.push(['method', 'GET only (read-only)']); }
  if (id === 'api') { info.push(['example request', featured ? `GET ${featured.path} as ${featured.identity}` : '—']); if (featured) info.push(['HTTP status', String(featured.http_status ?? '—')]); info.push(['fields in that response', featured ? String(featured.observations.length) : '—']); const ch = stages.slice(0, focus + 1).filter((s) => s.kind === 'change').pop(); if (ch?.added?.length) info.push(['unexpected property', ch.added.join(', ')]); }
  if (id === 'policy') { const den = featured?.observations.filter((o) => o.policy_state === 'EXPLICITLY_DENIED').length ?? 0; const al = featured?.observations.filter((o) => o.policy_state === 'ALLOWED' && o.presence === 'PRESENT').length ?? 0; info.push(['policy fingerprint', scan?.policy_fingerprint ?? '—']); info.push([`for ${featured?.identity ?? 'role'} on ${featured?.path ?? 'endpoint'}`, featured ? `${al} fields allowed, ${den} must never appear` : '—']); info.push(['engine', 'frozen Revision 2.3.5, deterministic']); }
  if (id === 'backend') { info.push(['run id', scan?.run_id ?? '—']); const last = stages.slice(0, focus + 1).filter((s) => s.backend).pop(); info.push(['verified by checkSubmission', last?.backend?.verified ? 'yes' : '—']); if (last?.backend?.findings_active !== undefined) info.push(['active findings', String(last.backend.findings_active)]); if (last?.backend?.findings_resolved !== undefined) info.push(['resolved findings', String(last.backend.findings_resolved)]); info.push(['storage', 'private in-memory database']); }
  if (id === 'ci') { const g = stages.slice(0, focus + 1).filter((s) => s.kind === 'gate' || s.gate).pop(); const st = g?.kind === 'gate' ? g.status : g?.gate?.status; info.push(['pipeline', 'SIMULATED (not GitHub Actions)']); info.push(['gate result', st ?? '—']); info.push(['exit code used', g ? String(g.exit_code) : '—']); }
  const fs: Finding[] = [];
  for (const s of stages.slice(0, focus + 1)) { if (s.kind === 'findings') fs.push(...(s.findings ?? [])); }
  const relevant = id === 'api' || id === 'policy' || id === 'backend' || id === 'agent' ? fs : id === 'ci' ? fs : [];
  const explain = t.path && ['api', 'policy', 'backend', 'agent', 'ci'].includes(id) ? t.path.reason : null;
  return { id, name: m.name, responsibility: m.responsibility, state: n.text, tone: n.tone, simulated: !m.real, info, events: evs, findings: relevant, explain };
}
