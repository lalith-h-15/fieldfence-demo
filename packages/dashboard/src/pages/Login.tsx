import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';

type DemoLoginInfo = { enabled: boolean; reviewer_username?: string; reviewer_hint?: string | null };

export function Login({ demo, onSuccess }: { demo?: DemoLoginInfo; onSuccess: (user: string, role?: string) => void }) {
  const defaultUsername = demo?.enabled && demo.reviewer_username ? demo.reviewer_username : 'admin';
  const [username, setUsername] = useState(defaultUsername);
  const [usernameEdited, setUsernameEdited] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!usernameEdited && demo?.enabled && demo.reviewer_username) {
      setUsername(demo.reviewer_username);
    }
  }, [demo?.enabled, demo?.reviewer_username, usernameEdited]);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { const r = await api<{ user: { username: string; role?: string } }>('/auth/login', { method: 'POST', body: { username: username.trim(), password } }); setPassword(''); onSuccess(r.user.username, r.user.role); }
    catch (err) { setPassword(''); setError(err instanceof ApiError ? (err.status === 401 ? 'Invalid username or password.' : err.message) : 'Sign-in failed.'); } finally { setBusy(false); }
  }
  return (
    <main className="login">
      <form onSubmit={submit} aria-labelledby="login-h">
        <h1 id="login-h">⛨ FieldFence</h1>
        <p className="muted">Sign in to the dashboard</p>
        {demo?.enabled && (
          <div className="state" role="note" style={{ marginBottom: '0.75rem', fontSize: '0.9rem' }}>
            <strong>Synthetic demo:</strong> data resets when the service restarts.<br />
            Limited reviewer account: <code>{demo.reviewer_username ?? 'reviewer'}</code>
            {demo.reviewer_hint ? <> / <code>{demo.reviewer_hint}</code></> : null}
          </div>
        )}
        <label>Username <input value={username} onChange={(e) => { setUsernameEdited(true); setUsername(e.target.value); }} autoComplete="username" required /></label>
        <label>Password <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
        {error && <p role="alert" className="state state-error">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
