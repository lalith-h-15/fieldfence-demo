import { useApi } from '../useApi';
import { useLive } from '../live';
import { Badge, Card, ErrorBlock, Loading, ago } from '../ui';
import type { SystemInfo } from '../types';

const fmtUptime = (s: number) => (s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`);

export function Settings() {
  const { data, error, loading, reload } = useApi<SystemInfo>('/system');
  const live = useLive();
  if (loading) return <Loading what="system health" />;
  if (error && !data) return <ErrorBlock error={error} onRetry={reload} />;
  if (!data) return null;
  return (
    <div className="page">
      <h1>Settings &amp; system health</h1>
      {data.warnings.length > 0 && <div className="note note-warn" role="note"><strong>Configuration notes</strong><ul>{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
      <div className="grid2">
        <Card title="Backend">
          <dl className="kv">
            <dt>Version</dt><dd>{data.version}</dd><dt>Node</dt><dd>{data.node}</dd><dt>Uptime</dt><dd>{fmtUptime(data.uptime_seconds)}</dd>
            <dt>Listening on</dt><dd><code>{data.bind.host}:{data.bind.port}</code> {data.bind.loopback_only ? <Badge tone="ok">loopback only</Badge> : <Badge tone="caution">network-reachable</Badge>}</dd>
            <dt>Schema</dt><dd>v{data.database.schema_version} (latest v{data.database.latest_migration})</dd>
          </dl>
        </Card>
        <Card title="Live updates (SSE)">
          <dl className="kv">
            <dt>This browser</dt><dd data-testid="settings-sse-status">{live.status}</dd><dt>Last event</dt><dd>{live.lastEventAt ? ago(live.lastEventAt) : 'none yet'}</dd>
            <dt>Cursor</dt><dd>{live.lastSeq ?? '—'}</dd><dt>Connected clients</dt><dd>{data.sse.connected_clients} / {data.sse.max_clients}</dd>
            <dt>Replay window</dt><dd>events {data.database.event_range.min}–{data.database.event_range.max} (keeps last {data.sse.retention_events})</dd>
          </dl>
        </Card>
      </div>
      <Card title="Stored data">
        <dl className="kv">{Object.entries(data.database.rows).map(([k, v]) => <><dt key={'k' + k}>{k}</dt><dd key={'v' + k} className="num">{v}</dd></>)}</dl>
      </Card>
      <Card title="Effective configuration (secrets redacted)">
        <dl className="kv">{Object.entries(data.config).map(([k, v]) => <><dt key={'k' + k}>{k}</dt><dd key={'v' + k}><code>{JSON.stringify(v)}</code></dd></>)}</dl>
        <p className="muted">Change these with environment variables and restart the backend — see <code>.env.example</code> and docs/TWO_COMPUTER.md.</p>
      </Card>
    </div>
  );
}
