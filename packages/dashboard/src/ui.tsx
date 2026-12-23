import type { ReactNode } from 'react';
import { ApiError } from './api';

export type Tone = 'danger' | 'warn' | 'caution' | 'ok' | 'neutral' | 'info';
const LABEL: Record<string, [string, Tone]> = {
  CONFIRMED_BOPLA: ['Confirmed BOPLA', 'danger'], BFLA_VIOLATION: ['BFLA violation', 'danger'], BOLA_VIOLATION: ['BOLA violation', 'danger'],
  UNREVIEWED_DRIFT: ['Unreviewed drift', 'warn'], DRIFT: ['Drift (review)', 'warn'], STATUS_ASSERTION_FAILED: ['Status check failed', 'caution'],
  OPERATIONAL_ERROR: ['Operational error', 'neutral'], PASS: ['Pass', 'ok'], NOT_EVALUATED: ['Not evaluated', 'neutral'],
  CRITICAL: ['Critical', 'danger'], HIGH: ['High', 'danger'], MEDIUM: ['Medium', 'caution'], REVIEW: ['Needs review', 'warn'], INFO: ['Info', 'neutral'],
  ONLINE: ['Online', 'ok'], OFFLINE: ['Offline', 'neutral'], REVOKED: ['Revoked', 'danger'], REACHABLE: ['Reachable', 'ok'], DEGRADED: ['Degraded', 'caution'], UNREACHABLE: ['Unreachable', 'danger'],
};
export const labelOf = (k: string): string => LABEL[k]?.[0] ?? k;
/** Shape + text always accompany colour, so state never relies on colour alone. */
const GLYPH: Record<Tone, string> = { danger: '■', warn: '▲', caution: '◆', ok: '●', neutral: '○', info: '●' };
export function Badge({ kind, tone, children }: { kind?: string; tone?: Tone; children?: ReactNode }) {
  const t = tone ?? (kind ? LABEL[kind]?.[1] : undefined) ?? 'neutral';
  return <span className={`badge tone-${t}`}><span aria-hidden="true">{GLYPH[t]}</span> {children ?? (kind ? labelOf(kind) : '')}</span>;
}

export function Loading({ what }: { what: string }) { return <p role="status" className="state state-loading">Loading {what}…</p>; }
export function ErrorBlock({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  return (
    <div role="alert" className="state state-error">
      <strong>{error.status === 0 ? 'Backend unreachable.' : 'Could not load data.'}</strong> {error.message}
      {onRetry && <> <button type="button" onClick={onRetry}>Retry</button></>}
    </div>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="state state-empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}

export function Card({ title, children, actions, id }: { title: string; children: ReactNode; actions?: ReactNode; id?: string }) {
  const hid = id ?? title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return <section className="card" aria-labelledby={hid}><div className="card-head"><h2 id={hid}>{title}</h2>{actions}</div>{children}</section>;
}
export function Stat({ label, value, tone, hint }: { label: string; value: ReactNode; tone?: Tone; hint?: string }) {
  return <div className={`stat ${tone ? 'tone-' + tone : ''}`}><div className="stat-value">{value}</div><div className="stat-label">{label}</div>{hint && <div className="stat-hint">{hint}</div>}</div>;
}

export const fmtTime = (iso: string | null | undefined): string => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(); };
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never'; const s = Math.round((now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return '—'; if (s < 5) return 'just now'; if (s < 60) return `${s}s ago`; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`; return `${Math.floor(s / 86400)}d ago`;
}
export const shortId = (id: string): string => (id.length > 14 ? id.slice(0, 11) + '…' : id);

export function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (o: number) => void }) {
  if (total <= limit) return <p className="muted" aria-live="polite">{total} {total === 1 ? 'result' : 'results'}</p>;
  const from = offset + 1, to = Math.min(total, offset + limit);
  return (
    <nav className="pager" aria-label="Pagination">
      <button type="button" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>Previous</button>
      <span aria-live="polite">{from}–{to} of {total}</span>
      <button type="button" disabled={to >= total} onClick={() => onChange(offset + limit)}>Next</button>
    </nav>
  );
}
