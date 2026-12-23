import { NavLink, Outlet } from 'react-router-dom';
import { useLive } from './live';
import type { LiveStatus } from './live';
import type { Mode } from './types';
import { ago } from './ui';

const STATUS_TEXT: Record<LiveStatus, string> = { connecting: 'Connecting…', live: 'Live', reconnecting: 'Reconnecting…', offline: 'Disconnected — retrying' };
const NAV_ALL: [string, string, boolean][] = [
  ['/', 'Overview', false],
  ['/findings', 'Findings', false],
  ['/review', 'Review queue', false],
  ['/executions', 'Execution history', false],
  ['/agents', 'Agents & targets', true],
  ['/settings', 'Settings & health', true],
];

export function ConnectionStatus() {
  const { status, lastEventAt } = useLive();
  return (
    <div className={`conn conn-${status}`} role="status" aria-live="polite" data-testid="connection-status">
      <span aria-hidden="true" className="dot" /> {STATUS_TEXT[status]}
      {status === 'live' && lastEventAt && <span className="muted"> · last event {ago(lastEventAt)}</span>}
    </div>
  );
}

export function Layout({ user, role = 'admin', demo = false, onLogout }: { user: string; role?: 'admin' | 'reviewer'; demo?: boolean; onLogout: () => void }) {
  const { mode, setMode, status } = useLive();
  const nav = NAV_ALL.filter(([, , adminOnly]) => !adminOnly || role === 'admin');
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      {demo && (
        <div className="banner" role="note" style={{ background: '#1e293b', color: '#e2e8f0', borderBottom: '1px solid #38bdf8' }}>
          Synthetic demo data only — resets when the service restarts. Signed in as limited <strong>{role}</strong> account ({user}).
        </div>
      )}
      <header className="topbar">
        <div className="brand"><span aria-hidden="true">⛨</span> FieldFence</div>
        <nav aria-label="Main"><ul>{nav.map(([to, label]) => <li key={to}><NavLink to={to} end={to === '/'}>{label}</NavLink></li>)}</ul></nav>
        <div className="tools">
          <label>Data <select value={mode} onChange={(e) => setMode(e.target.value as Mode)} aria-label="Data set">
            <option value="run">Live runs</option><option value="benchmark">Benchmark</option><option value="all">Everything</option></select></label>
          <ConnectionStatus />
          <span className="muted user">{user}</span>
          <button type="button" onClick={onLogout}>Sign out</button>
        </div>
      </header>
      {(status === 'offline' || status === 'reconnecting') && <div className="banner" role="alert">Live updates are interrupted. Data shown may be out of date; it refreshes automatically when the connection returns.</div>}
      <main id="main" tabIndex={-1}><Outlet /></main>
    </div>
  );
}
