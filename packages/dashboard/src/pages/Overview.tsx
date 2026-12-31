import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useApi } from '../useApi';
import { useLive } from '../live';
import { Badge, Card, Empty, ErrorBlock, Loading, Stat, ago, fmtTime, labelOf } from '../ui';
import { Topology } from '../Topology';
import type { Overview as O } from '../types';

export function Overview({ demo = false }: { demo?: boolean }) {
  const { mode } = useLive();
  const { data, error, loading, reload, refreshing } = useApi<O>(`/overview?mode=${mode}`);
  const [demoBusy, setDemoBusy] = useState<'scan' | 'reset' | null>(null);
  const [demoMsg, setDemoMsg] = useState<string | null>(null);
  async function trigger(action: 'scan' | 'reset') {
    setDemoBusy(action); setDemoMsg(null);
    try {
      const r = await api<{ run_id: string; exit_code: number }>(`/demo/${action}`, { method: 'POST', body: {} });
      setDemoMsg(`${action === 'scan' ? 'Fixed scan complete' : 'Demo reset complete'} (${r.run_id}, exit ${r.exit_code}).`);
      reload();
    } catch (e) { setDemoMsg(e instanceof ApiError ? e.message : 'Demo action failed.'); }
    finally { setDemoBusy(null); }
  }
  if (loading) return <Loading what="overview" />;
  if (error && !data) return <ErrorBlock error={error} onRetry={reload} />;
  if (!data) return null;
  const f = data.findings;
  const empty = data.totals.executions === 0;
  return (
    <div className="page" aria-busy={refreshing}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h1>Overview</h1>
        {demo && (
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <button type="button" disabled={demoBusy !== null} onClick={() => trigger('scan')}>
              {demoBusy === 'scan' ? 'Scanning…' : 'Run fixed scan'}
            </button>
            <button type="button" disabled={demoBusy !== null} onClick={() => trigger('reset')}>
              {demoBusy === 'reset' ? 'Resetting…' : 'Reset demo'}
            </button>
          </div>
        )}
      </div>
      {demoMsg && <p role="status" className="muted" style={{ marginTop: 0 }}>{demoMsg}</p>}
      {error && <ErrorBlock error={error} onRetry={reload} />}
      {empty && <Empty title="No runs yet">Start an agent and submit a run (<code>fieldfence-agent run --config … --submit</code>). Results appear here live.</Empty>}
      <div className="stats" role="group" aria-label="Key numbers">
        <Stat label="Confirmed security findings (active)" value={f.confirmed_security_active} tone={f.confirmed_security_active ? 'danger' : 'ok'} hint={`${f.confirmed_security_all_time} all-time`} />
        <Stat label="Unreviewed drift (active)" value={f.unreviewed_drift_active} tone={f.unreviewed_drift_active ? 'warn' : 'ok'} hint="Needs human review — not a confirmed vulnerability" />
        <Stat label="Executions" value={data.totals.executions} hint={`${data.totals.passed} passed`} />
        <Stat label="Operational errors" value={data.totals.operational_errors} tone={data.totals.operational_errors ? 'caution' : undefined} hint="Not findings: the check could not complete" />
        <Stat label="Agents online" value={`${data.agents.online} / ${data.agents.total}`} />
      </div>

      <div className="grid2">
        <Card title="Latest run">
          {data.latest_run ? (
            <dl className="kv">
              <dt>Label</dt><dd><Link to={`/executions?run_id=${data.latest_run.run_id}`}>{data.latest_run.run_label}</Link></dd>
              <dt>Received</dt><dd title={fmtTime(data.latest_run.received_at)}>{ago(data.latest_run.received_at)}</dd>
              <dt>Agent</dt><dd>{data.latest_run.agent_name}</dd>
              <dt>Target</dt><dd>{data.latest_run.target_origin ?? 'unknown'}</dd>
              <dt>Executions</dt><dd>{data.latest_run.execution_count} ({data.latest_run.passed} pass)</dd>
              <dt>Findings</dt><dd>{data.latest_run.security_findings} security · {data.latest_run.drift_findings} drift</dd>
            </dl>
          ) : <Empty title="Nothing received yet" />}
        </Card>
        <Card title="Active findings by class">
          {Object.keys(f.by_class_active).length === 0 ? <Empty title="No active findings">Every check passed on its latest run.</Empty> : (
            <ul className="plain">{Object.entries(f.by_class_active).map(([c, n]) => (
              <li key={c}><Link to={`/findings?class=${c}&status=active`}><Badge kind={c} /></Link> <span className="num">{n}</span></li>))}</ul>
          )}
        </Card>
      </div>

      <Card title="Topology" actions={<span className="muted">agents → target APIs (real state only)</span>}><Topology targets={data.targets} agents={data.agents.items} /></Card>

      <Card title="Recent runs">
        {data.recent_runs.length === 0 ? <Empty title="No runs" /> : (
          <div className="table-wrap"><table>
            <caption className="sr-only">Most recent runs</caption>
            <thead><tr><th scope="col">Run</th><th scope="col">Agent</th><th scope="col">Received</th><th scope="col">Executions</th><th scope="col">Security</th><th scope="col">Drift</th><th scope="col">Op. errors</th></tr></thead>
            <tbody>{data.recent_runs.map((r) => (
              <tr key={r.run_id}><td><Link to={`/executions?run_id=${r.run_id}`}>{r.run_label}</Link>{r.mode !== 'run' && <> <Badge tone="info">{labelOf(r.mode)}</Badge></>}</td><td>{r.agent_name}</td>
                <td title={fmtTime(r.received_at)}>{ago(r.received_at)}</td><td className="num">{r.execution_count}</td><td className="num">{r.security_findings}</td><td className="num">{r.drift_findings}</td><td className="num">{r.operational_errors}</td></tr>))}</tbody>
          </table></div>
        )}
      </Card>
    </div>
  );
}
