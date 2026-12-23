import { useState } from 'react';
import { api, ApiError } from '../api';
import { useApi } from '../useApi';
import { useLive } from '../live';
import { Badge, Card, Empty, ErrorBlock, Loading, ago, fmtTime } from '../ui';
import type { Agent, Target } from '../types';

export function Agents() {
  const { mode } = useLive();
  const agents = useApi<{ items: Agent[] }>('/agents');
  const targets = useApi<{ items: Target[] }>(`/targets?mode=${mode}`);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setFormError(null);
    try {
      const r = await api<{ token: string; agent: { name: string } }>('/agents', { method: 'POST', body: { name: name.trim() } });
      setIssued({ name: r.agent.name, token: r.token }); setName(''); setCopied(false); agents.reload();
    } catch (err) { setFormError(err instanceof ApiError ? err.message : 'Failed to create agent.'); } finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setActionError(null);
    try { await api(`/agents/${id}/revoke`, { method: 'POST', body: {} }); setConfirming(null); agents.reload(); }
    catch (err) { setActionError(err instanceof ApiError ? err.message : 'Failed to revoke.'); setConfirming(null); }
  }
  async function copy() { try { await navigator.clipboard.writeText(issued!.token); setCopied(true); } catch { setCopied(false); } }

  return (
    <div className="page">
      <h1>Agents &amp; targets</h1>
      <Card title="Register an agent">
        <form onSubmit={create} className="inline-form">
          <label>Agent name <input value={name} onChange={(e) => setName(e.target.value)} minLength={3} maxLength={60} required placeholder="e.g. laptop-agent" aria-describedby="name-help" /></label>
          <button type="submit" disabled={busy || name.trim().length < 3}>{busy ? 'Creating…' : 'Create agent & token'}</button>
          <span id="name-help" className="muted">3–60 letters, digits, spaces, _ . -</span>
        </form>
        {formError && <p role="alert" className="state state-error">{formError}</p>}
        {issued && (
          <div className="note note-warn token-box" role="alert">
            <strong>Token for “{issued.name}” — shown once.</strong> It cannot be recovered; only its hash is stored. Put it in the agent machine's environment as <code>FIELDFENCE_AGENT_TOKEN</code>.
            <pre aria-label="Agent token" tabIndex={0}>{issued.token}</pre>
            <button type="button" onClick={copy}>{copied ? 'Copied' : 'Copy token'}</button>{' '}
            <button type="button" onClick={() => setIssued(null)}>I have saved it — hide</button>
          </div>)}
      </Card>

      <Card title="Agents">
        {actionError && <p role="alert" className="state state-error">{actionError}</p>}
        {agents.loading ? <Loading what="agents" /> : agents.error && !agents.data ? <ErrorBlock error={agents.error} onRetry={agents.reload} /> : !agents.data?.items.length ? <Empty title="No agents registered">Create one above and give its token to the machine that will run the checks.</Empty> : (
          <div className="table-wrap"><table>
            <caption className="sr-only">Registered agents</caption>
            <thead><tr><th scope="col">Name</th><th scope="col">Status</th><th scope="col">Last seen</th><th scope="col">Runs</th><th scope="col">Created</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{agents.data.items.map((a) => (
              <tr key={a.id}><td>{a.name}<div className="muted"><code>{a.id}</code></div></td><td><Badge kind={a.status} /></td><td title={fmtTime(a.last_seen_at)}>{ago(a.last_seen_at)}</td>
                <td className="num">{a.runs}</td><td title={fmtTime(a.created_at)}>{ago(a.created_at)}</td>
                <td>{a.status === 'REVOKED' ? <span className="muted">revoked {ago(a.revoked_at)}</span> : confirming === a.id ? (
                  <><button type="button" className="danger" onClick={() => revoke(a.id)}>Confirm revoke</button> <button type="button" onClick={() => setConfirming(null)}>Cancel</button></>
                ) : <button type="button" onClick={() => setConfirming(a.id)} aria-label={`Revoke ${a.name}`}>Revoke</button>}</td></tr>))}</tbody>
          </table></div>)}
      </Card>

      <Card title="Targets">
        {targets.loading ? <Loading what="targets" /> : targets.error && !targets.data ? <ErrorBlock error={targets.error} onRetry={targets.reload} /> : !targets.data?.items.length ? <Empty title="No targets observed">A target appears here after an agent submits a run against it.</Empty> : (
          <div className="table-wrap"><table>
            <caption className="sr-only">Target APIs seen by agents</caption>
            <thead><tr><th scope="col">Target</th><th scope="col">Health</th><th scope="col">Serializer</th><th scope="col">Reported by</th><th scope="col">Last run</th><th scope="col">Responses</th></tr></thead>
            <tbody>{targets.data.items.map((t) => (
              <tr key={t.agent_id + t.target_origin + t.mode}><td><code>{t.target_origin}</code></td><td><Badge kind={t.health} /></td>
                <td>{t.target_meta ? `${t.target_meta.serializer}${t.target_meta.added_fields.length ? ` (+${t.target_meta.added_fields.join(', ')})` : ''}` : <span className="muted">not reported</span>}</td>
                <td>{t.agent_name}</td><td title={fmtTime(t.received_at)}>{ago(t.received_at)}</td><td className="num">{t.executions - t.no_response}/{t.executions}</td></tr>))}</tbody>
          </table></div>)}
      </Card>
    </div>
  );
}
