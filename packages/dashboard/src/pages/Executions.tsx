import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useApi } from '../useApi';
import { useLive } from '../live';
import { qs } from '../api';
import { Badge, Card, Empty, ErrorBlock, Loading, Pager, ago, fmtTime, shortId } from '../ui';
import type { Execution, Page } from '../types';

const LIMIT = 30;
const VERDICTS = ['PASS', 'CONFIRMED_BOPLA', 'BFLA_VIOLATION', 'BOLA_VIOLATION', 'STATUS_ASSERTION_FAILED', 'OPERATIONAL_ERROR', 'DRIFT', 'NOT_EVALUATED'];

export function Executions() {
  const { mode } = useLive();
  const [sp, setSp] = useSearchParams();
  const get = (k: string) => sp.get(k) ?? '';
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); if (k !== 'offset') n.delete('offset'); setSp(n, { replace: true }); };
  const offset = Number(get('offset')) || 0;
  const { data, error, loading, reload, refreshing } = useApi<Page<Execution>>(`/executions${qs({ mode, verdict: get('verdict'), identity: get('identity'), run_id: get('run_id'), q: get('q'), limit: LIMIT, offset })}`);
  return (
    <div className="page" aria-busy={refreshing}>
      <h1>Execution history</h1>
      <p className="muted">Every check any agent has run, newest first. A verdict of “Needs review” drift is never a confirmed vulnerability.</p>
      <form className="filters" role="search" aria-label="Filter executions" onSubmit={(e) => e.preventDefault()}>
        <label>Verdict <select value={get('verdict')} onChange={(e) => set('verdict', e.target.value)}><option value="">All</option>{VERDICTS.map((v) => <option key={v} value={v}>{v.replace(/_/g, ' ').toLowerCase()}</option>)}</select></label>
        <label>Identity <input value={get('identity')} onChange={(e) => set('identity', e.target.value)} placeholder="e.g. faculty_a" /></label>
        <label>Search <input type="search" value={get('q')} onChange={(e) => set('q', e.target.value)} placeholder="path or id" /></label>
        {get('run_id') && <span className="chip">Run {shortId(get('run_id'))} <button type="button" onClick={() => set('run_id', '')} aria-label="Clear run filter">✕</button></span>}
      </form>
      {loading ? <Loading what="executions" /> : error && !data ? <ErrorBlock error={error} onRetry={reload} /> : !data ? null : (
        <>
          {error && <ErrorBlock error={error} onRetry={reload} />}
          {data.items.length === 0 ? <Empty title="No executions">{get('verdict') || get('q') || get('identity') || get('run_id') ? 'Nothing matches these filters.' : 'No agent has submitted a run yet.'}</Empty> : (
            <div className="table-wrap"><table>
              <caption className="sr-only">Executions</caption>
              <thead><tr><th scope="col">When</th><th scope="col">Verdict</th><th scope="col">Identity</th><th scope="col">Endpoint</th><th scope="col">HTTP</th><th scope="col">Findings</th><th scope="col">Agent</th></tr></thead>
              <tbody>{data.items.map((e) => (
                <tr key={e.execution_id}>
                  <td title={fmtTime(e.started_at)}>{ago(e.started_at)}</td><td><Link to={`/executions/${e.execution_id}`}><Badge kind={e.verdict} /></Link></td><td>{e.identity}</td>
                  <td><code>{e.path}</code></td><td className="num">{e.http_status ?? '—'}<span className="muted"> / exp {e.expected_status}</span></td><td className="num">{e.finding_count}</td><td>{e.agent_name}</td>
                </tr>))}</tbody>
            </table></div>)}
          <Pager total={data.total} limit={LIMIT} offset={offset} onChange={(o) => set('offset', String(o))} />
        </>)}
    </div>
  );
}

export function ExecutionDetail() {
  const { id } = useParams();
  const { data, error, loading, reload } = useApi<Execution>(`/executions/${encodeURIComponent(id ?? '')}`);
  if (loading) return <Loading what="execution" />;
  if (error && !data) return error.status === 404 ? <Empty title="Execution not found"><Link to="/executions">Back to history</Link></Empty> : <ErrorBlock error={error} onRetry={reload} />;
  if (!data) return null;
  return (
    <div className="page">
      <p><Link to="/executions">← Execution history</Link></p>
      <h1>Execution <Badge kind={data.verdict} /></h1>
      <Card title="Summary"><dl className="kv">
        <dt>Endpoint</dt><dd><code>GET {data.path}</code></dd><dt>Identity</dt><dd>{data.identity}</dd>
        <dt>HTTP status</dt><dd>{data.http_status ?? 'no response'} (expected {data.expected_status})</dd>
        <dt>Status check</dt><dd>{data.status_result}</dd><dt>Object access (BOLA)</dt><dd>{data.bola_result}</dd><dt>Property check (BOPLA)</dt><dd>{data.bopla_outcome}</dd>
        {data.operational_code && <><dt>Operational error</dt><dd>{data.operational_code}</dd></>}
        <dt>Duration</dt><dd>{data.duration_ms ?? '—'} ms</dd><dt>Started</dt><dd>{fmtTime(data.started_at)}</dd>
        <dt>Run</dt><dd><Link to={`/executions?run_id=${data.run_id}`}>{data.run_label}</Link> ({data.mode})</dd><dt>Agent</dt><dd>{data.agent_name}</dd>
        <dt>Execution id</dt><dd><code className="wrap">{data.execution_id}</code></dd>
      </dl></Card>
      <Card title="Findings from this execution">
        {!data.findings?.length ? <Empty title="No findings">This execution produced no findings.</Empty> : (
          <ul className="plain">{data.findings.map((f) => <li key={f.id}><Link to={`/findings/${f.id}`}><Badge kind={f.class} /></Link> <code>{f.property_path ?? f.path}</code></li>)}</ul>)}
      </Card>
    </div>
  );
}
