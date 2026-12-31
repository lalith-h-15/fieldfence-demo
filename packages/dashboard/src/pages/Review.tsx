import { useState } from 'react';
import { api, ApiError } from '../api';
import { useApi } from '../useApi';
import { sensitiveReason } from '@fieldfence/contract/src/sensitive';
import { Badge, Card, Empty, ErrorBlock, Loading, Stat, ago, fmtTime } from '../ui';
import type { ReviewData, ReviewItem, ReviewStatus } from '../types';

const TONE: Record<ReviewStatus, 'caution' | 'ok' | 'danger' | 'neutral'> = { PENDING: 'caution', ALLOWED: 'ok', BLOCKED: 'danger', WAIVED: 'neutral' };
const TEXT: Record<ReviewStatus, string> = { PENDING: 'Needs review', ALLOWED: 'Allowed', BLOCKED: 'Blocked', WAIVED: 'Waived' };
type Choice = 'ALLOW' | 'BLOCK' | 'WAIVE';

function DecisionForm({ item, onDone, onCancel }: { item: ReviewItem; onDone: () => void; onCancel: () => void }) {
  const [decision, setDecision] = useState<Choice>('ALLOW');
  const [note, setNote] = useState(''); const [days, setDays] = useState('30');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const needNote = decision !== 'ALLOW';
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    const body: Record<string, unknown> = { finding_id: item.finding_id, decision, note: note.trim() };
    if (decision === 'WAIVE' && days) body.expires_at = new Date(Date.now() + Number(days) * 86400_000).toISOString();
    try { await api('/reviews', { method: 'POST', body }); onDone(); }
    catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not record the decision.'); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="inline-form" aria-label={`Decision for ${item.property_path}`}>
      <fieldset className="choices"><legend className="sr-only">Decision for {item.property_path}</legend>
        {(['ALLOW', 'BLOCK', 'WAIVE'] as Choice[]).map((c) => (
          <label key={c}><input type="radio" name={`d-${item.finding_id}`} value={c} checked={decision === c} onChange={() => setDecision(c)} /> {c === 'ALLOW' ? 'Allow' : c === 'BLOCK' ? 'Block' : 'Waive'}</label>))}
      </fieldset>
      <label>Reason {needNote ? '(required)' : '(optional)'} <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required={needNote} minLength={needNote ? 3 : 0} aria-label="Reason" /></label>
      {decision === 'WAIVE' && <label>Expires in (days) <input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} aria-label="Waive for days" /></label>}
      <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Record decision'}</button> <button type="button" onClick={onCancel}>Cancel</button>
      {err && <p role="alert" className="state state-error">{err}</p>}
    </form>
  );
}

export function Review() {
  const d = useApi<ReviewData>('/reviews');
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="page">
      <h1>Review queue</h1>
      <p className="muted">Fields the API started returning that nobody has approved yet (unreviewed drift — <strong>not</strong> a confirmed vulnerability). Decide each one; every decision is kept in the history below.
        <strong> Allow</strong> adds it to the role's allow-list, <strong>Block</strong> adds it to the deny-list (the next agent run then reports it as a confirmed breach and fails CI), <strong>Waive</strong> accepts it for a while without changing policy.
        Allow and Block take effect when the agent runs with <code>--apply-reviews</code>.</p>
      {d.loading ? <Loading what="review queue" /> : d.error && !d.data ? <ErrorBlock error={d.error} onRetry={d.reload} /> : d.data && (<>
        <div className="stats">
          <Stat label="Needs review" value={d.data.counts.PENDING ?? 0} tone={d.data.counts.PENDING ? 'warn' : 'ok'} />
          <Stat label="Allowed" value={d.data.counts.ALLOWED ?? 0} tone="ok" /><Stat label="Blocked" value={d.data.counts.BLOCKED ?? 0} tone="danger" /><Stat label="Waived" value={d.data.counts.WAIVED ?? 0} />
        </div>
        <Card title="Queue" actions={<a href="/api/v1/reviews/export" download="fieldfence-policy-overrides.json">Export decisions (policy additions)</a>}>
          {!d.data.items.length ? <Empty title="Nothing to review">No unreviewed drift is currently active in live runs.</Empty> : (
            <div className="table-wrap"><table>
              <caption className="sr-only">Fields awaiting a decision</caption>
              <thead><tr><th scope="col">Field</th><th scope="col">Seen on</th><th scope="col">First seen</th><th scope="col">Runs</th><th scope="col">Status</th><th scope="col">Decision</th></tr></thead>
              <tbody>{d.data.items.map((i) => (
                <tr key={i.finding_id}>
                  <td><code>{i.property_path}</code>{sensitiveReason(i.property_path) && <div><Badge tone="warn">sensitive-looking name: {sensitiveReason(i.property_path)}</Badge></div>}</td>
                  <td>{i.identity} <span className="muted">GET {i.path}</span></td>
                  <td title={fmtTime(i.first_seen)}>{ago(i.first_seen)}</td><td className="num">{i.occurrences}</td>
                  <td><Badge tone={TONE[i.status]}>{TEXT[i.status]}</Badge>{i.decision && <div className="muted">by {i.decision.reviewer}</div>}</td>
                  <td>{open === i.finding_id
                    ? <DecisionForm item={i} onCancel={() => setOpen(null)} onDone={() => { setOpen(null); d.reload(); }} />
                    : <button type="button" onClick={() => setOpen(i.finding_id)} aria-label={`${i.status === 'PENDING' ? 'Review' : 'Change decision for'} ${i.property_path}`}>{i.status === 'PENDING' ? 'Review' : 'Change'}</button>}</td>
                </tr>))}</tbody>
            </table></div>)}
        </Card>
        <Card title="Decision history">
          {!d.data.history.length ? <Empty title="No decisions yet">Decisions you record appear here with who made them and when. Rows are never edited or removed.</Empty> : (
            <div className="table-wrap"><table>
              <caption className="sr-only">Most recent review decisions</caption>
              <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Decision</th><th scope="col">Field</th><th scope="col">Reason</th></tr></thead>
              <tbody>{d.data.history.map((h) => (
                <tr key={h.id}><td title={fmtTime(h.decided_at)}>{ago(h.decided_at)}</td><td>{h.reviewer}</td>
                  <td><Badge tone={h.decision === 'ALLOW' ? 'ok' : h.decision === 'BLOCK' ? 'danger' : 'neutral'}>{h.decision === 'ALLOW' ? 'Allowed' : h.decision === 'BLOCK' ? 'Blocked' : 'Waived'}</Badge>{h.expires_at && <div className="muted">until {fmtTime(h.expires_at)}</div>}</td>
                  <td><code>{h.property_path}</code><div className="muted">{h.policy_key}</div></td><td>{h.note || <span className="muted">—</span>}</td></tr>))}</tbody>
            </table></div>)}
        </Card>
      </>)}
    </div>
  );
}
