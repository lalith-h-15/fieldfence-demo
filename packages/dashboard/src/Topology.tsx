// 2D topology: strictly derived from stored data. An edge exists only if an agent has actually submitted a run for that target;
// colour/label come from the most recent run's real responses. No simulated nodes, no decorative traffic.
// Receives non-sensitive agent summaries (id, name, status) from /overview so both admins and reviewers see the real topology without hitting admin-only /agents.
import type { AgentSummary, Target } from './types';
import { labelOf } from './ui';

const COLOR: Record<string, string> = { REACHABLE: 'var(--ok)', DEGRADED: 'var(--caution)', UNREACHABLE: 'var(--danger)', ONLINE: 'var(--ok)', OFFLINE: 'var(--muted)', REVOKED: 'var(--danger)' };

export function Topology({ targets, agents = [] }: { targets: Target[]; agents?: AgentSummary[] }) {
  const agentsWithRuns = agents.filter((a) => targets.some((t) => t.agent_id === a.id));
  const origins = [...new Set(targets.map((t) => t.target_origin))];
  if (targets.length === 0) return <p className="muted">No target has been observed yet. Targets appear after an agent submits its first run.</p>;
  const rows = Math.max(agentsWithRuns.length, origins.length);
  const H = 40 + rows * 64;
  const y = (i: number) => 40 + i * 64;
  return (
    <figure className="topo">
      <svg viewBox={`0 0 640 ${H}`} role="img" aria-label={`Topology: ${agentsWithRuns.length} agent(s) reporting on ${origins.length} target API(s)`}>
        {targets.map((t) => {
          const ai = agentsWithRuns.findIndex((a) => a.id === t.agent_id); const oi = origins.indexOf(t.target_origin);
          if (ai < 0) return null;
          return <line key={t.agent_id + t.target_origin + t.mode} x1={190} y1={y(ai)} x2={450} y2={y(oi)} stroke={COLOR[t.health]} strokeWidth={2} strokeDasharray={t.health === 'REACHABLE' ? undefined : '6 4'} />;
        })}
        {agentsWithRuns.map((a, i) => (
          <g key={a.id} data-testid={`node-agent-${a.name}`}>
            <rect x={20} y={y(i) - 22} width={170} height={44} rx={8} fill="var(--panel)" stroke={COLOR[a.status]} strokeWidth={2} />
            <text x={105} y={y(i) - 3} textAnchor="middle" className="t-main">{a.name.slice(0, 20)}</text>
            <text x={105} y={y(i) + 13} textAnchor="middle" className="t-sub">agent · {labelOf(a.status)}</text>
          </g>))}
        {origins.map((o, i) => {
          const worst = targets.filter((t) => t.target_origin === o).map((t) => t.health).sort().at(-1) ?? 'REACHABLE';
          const health = targets.some((t) => t.target_origin === o && t.health === 'UNREACHABLE') ? 'UNREACHABLE' : targets.some((t) => t.target_origin === o && t.health === 'DEGRADED') ? 'DEGRADED' : worst;
          return (
            <g key={o} data-testid={`node-target-${o}`}>
              <rect x={450} y={y(i) - 22} width={170} height={44} rx={8} fill="var(--panel)" stroke={COLOR[health]} strokeWidth={2} />
              <text x={535} y={y(i) - 3} textAnchor="middle" className="t-main">{o.replace(/^https?:\/\//, '').slice(0, 24)}</text>
              <text x={535} y={y(i) + 13} textAnchor="middle" className="t-sub">target · {labelOf(health)}</text>
            </g>);
        })}
      </svg>
      <figcaption className="muted">Dashed line = the agent's latest run got no response from some or all endpoints. Health reflects that run only.</figcaption>
    </figure>
  );
}
