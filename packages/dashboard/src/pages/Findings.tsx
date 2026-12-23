import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useApi } from '../useApi';
import { useLive } from '../live';
import { qs } from '../api';
import { Badge, Card, Empty, ErrorBlock, Loading, Pager, ago, fmtTime, labelOf } from '../ui';
import type { Finding, Page } from '../types';

const LIMIT = 25;
const CLASSES = ['CONFIRMED_BOPLA', 'BFLA_VIOLATION', 'BOLA_VIOLATION', 'UNREVIEWED_DRIFT', 'STATUS_ASSERTION_FAILED', 'OPERATIONAL_ERROR'];
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'REVIEW', 'INFO'];

export function Findings() {
  const { mode } = useLive();
  const [sp, setSp] = useSearchParams();
  const get = (k: string, d = '') => sp.get(k) ?? d;
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); if (k !== 'offset') n.delete('offset'); setSp(n, { replace: true }); };
  const offset = Number(get('offset', '0')) || 0;
  const status = get('status', 'active'); // default view: what is still wrong now
  const path = `/findings${qs({ mode, status: status === 'all' ? undefined : status, class: get('class'), severity: get('severity'), identity: get('identity'), q: get('q'), sort: get('sort', 'severity'), dir: get('dir', 'asc'), view: 'latest', limit: LIMIT, offset })}`;
  const { data, error, loading, reload, refreshing } = useApi<Page<Finding>>(path);

  return (
    <div className="page" aria-busy={refreshing}>
      <h1>Findings</h1>
      <p className="muted">One row per distinct problem (endpoint + identity + property). “Active” means the most recent execution of that check still shows it.</p>
      <form className="filters" role="search" aria-label="Filter findings" onSubmit={(e) => e.preventDefault()}>
        <label>Status <select value={status} onChange={(e) => set('status', e.target.value)}><option value="active">Active</option><option value="resolved">Resolved</option><option value="all">All</option></select></label>
        <label>Class <select value={get('class')} onChange={(e) => set('class', e.target.value)}><option value="">All classes</option>{CLASSES.map((c) => <option key={c} value={c}>{labelOf(c)}</option>)}</select></label>
        <label>Severity <select value={get('severity')} onChange={(e) => set('severity', e.target.value)}><option value="">Any</option>{SEVERITIES.map((s) => <option key={s} value={s}>{labelOf(s)}</option>)}</select></label>
        <label>Identity <input value={get('identity')} onChange={(e) => set('identity', e.target.value)} placeholder="e.g. s101" /></label>
        <label>Search <input type="search" value={get('q')} onChange={(e) => set('q', e.target.value)} placeholder="path or property" /></label>
      </form>
      {loading ? <Loading what="findings" /> : error && !data ? <ErrorBlock error={error} onRetry={reload} /> : !data ? null : (
        <>
          {error && <ErrorBlock error={error} onRetry={reload} />}
          {data.items.length === 0 ? (
            <Empty title={status === 'active' && !get('class') && !get('q') && !get('severity') && !get('identity') ? 'No active findings' : 'No findings match these filters'}>
              {status === 'active' ? 'Every check currently passes — or nothing has been run yet.' : 'Try widening the filters.'}</Empty>
          ) : (
            <div className="table-wrap"><table>
              <caption className="sr-only">Findings</caption>
              <thead><tr><th scope="col">Class</th><th scope="col">Severity</th><th scope="col">Identity</th><th scope="col">Endpoint</th><th scope="col">Property</th><th scope="col">State</th><th scope="col">Seen</th></tr></thead>
              <tbody>{data.items.map((f) => (
                <tr key={f.id}>
                  <td><Link to={`/findings/${f.id}`}><Badge kind={f.class} /></Link></td><td><Badge kind={f.severity} /></td><td>{f.identity}</td>
                  <td><code>{f.path}</code></td><td><code>{f.property_path ?? '—'}</code></td>
                  <td>{f.active ? <Badge tone="danger">Active</Badge> : <Badge tone="ok">Resolved</Badge>}</td><td title={fmtTime(f.created_at)}>{ago(f.created_at)}{f.occurrences > 1 ? ` · ×${f.occurrences}` : ''}</td>
                </tr>))}</tbody>
            </table></div>
          )}
          <Pager total={data.total} limit={LIMIT} offset={offset} onChange={(o) => set('offset', String(o))} />
        </>
      )}
    </div>
  );
}

export function FindingDetail() {
  const { id } = useParams();
  const { data, error, loading, reload } = useApi<Finding>(`/findings/${encodeURIComponent(id ?? '')}`);
  if (loading) return <Loading what="finding" />;
  if (error && !data) return error.status === 404 ? <Empty title="Finding not found"><Link to="/findings">Back to findings</Link></Empty> : <ErrorBlock error={error} onRetry={reload} />;
  if (!data) return null;
  const ev = data.evidence;
  return (
    <div className="page">
      <p><Link to="/findings">← All findings</Link></p>
      <h1><Badge kind={data.class} /> <span className="sr-only">finding</span> {data.property_path ? <code>{data.property_path}</code> : null}</h1>
      {data.category === 'DRIFT' && <div className="note note-warn" role="note"><strong>Unreviewed drift — not a confirmed vulnerability.</strong> A property appeared that the policy has not classified. A human must decide whether it is allowed or denied.</div>}
      {data.category === 'SECURITY' && <div className="note note-danger" role="note"><strong>Confirmed by the deterministic frozen rules.</strong> {data.explanation}</div>}
      <Card title="Details"><dl className="kv">
        <dt>Severity</dt><dd><Badge kind={data.severity} /></dd><dt>State</dt><dd>{data.active ? 'Active — latest execution still shows it' : 'Resolved — a later execution no longer shows it'}</dd>
        <dt>Identity</dt><dd>{data.identity}</dd><dt>Endpoint</dt><dd><code>GET {data.path}</code></dd><dt>HTTP status</dt><dd>{data.http_status ?? 'no response'}</dd>
        <dt>Policy state</dt><dd>{data.policy_state ?? '—'}</dd><dt>Presence</dt><dd>{data.presence ?? '—'}</dd>
        <dt>Target</dt><dd>{data.target_origin ?? 'unknown'}{data.api_version ? ` (API ${data.api_version})` : ''}</dd>
        <dt>Agent</dt><dd>{data.agent_name}</dd><dt>First seen here</dt><dd>{fmtTime(data.created_at)} · seen {data.occurrences}×</dd>
        <dt>Execution</dt><dd><Link to={`/executions/${data.execution_id}`}><code>{data.execution_id}</code></Link></dd>
      </dl></Card>
      <Card title="Evidence">
        {!ev ? <Empty title="No evidence recorded" /> : (
          <>
            <p className="muted">The agent never uploads the leaked value. Only a keyed, non-reversible fingerprint and shape metadata are stored.</p>
            <dl className="kv">
              <dt>Decision</dt><dd>{ev.decision}</dd><dt>Value kinds</dt><dd>{ev.leaf_kinds.join(', ') || '—'}</dd><dt>Value types</dt><dd>{ev.value_types.join(', ') || '—'}</dd>
              <dt>Occurrences</dt><dd>{ev.occurrences}</dd><dt>Max length</dt><dd>{ev.max_value_length}</dd>
              <dt>Fingerprint</dt><dd><code className="wrap">{ev.fingerprint.algorithm}:{ev.fingerprint.key_id}:{ev.fingerprint.digest}</code></dd>
              <dt>Masked preview</dt><dd>{ev.preview ?? 'disabled (default)'}</dd>
            </dl>
          </>)}
      </Card>
    </div>
  );
}
