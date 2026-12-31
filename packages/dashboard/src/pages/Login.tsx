import { useState } from 'react';
import { api, ApiError } from '../api';

export function Login({ onSuccess }: { onSuccess: (user: string) => void }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { const r = await api<{ user: { username: string } }>('/auth/login', { method: 'POST', body: { username, password } }); setPassword(''); onSuccess(r.user.username); }
    catch (err) { setPassword(''); setError(err instanceof ApiError ? (err.status === 401 ? 'Invalid username or password.' : err.message) : 'Sign-in failed.'); } finally { setBusy(false); }
  }
  return (
    <main className="login">
      <form onSubmit={submit} aria-labelledby="login-h">
        <h1 id="login-h">⛨ FieldFence</h1>
        <p className="muted">Sign in to the dashboard</p>
        <label>Username <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required /></label>
        <label>Password <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
        {error && <p role="alert" className="state state-error">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="muted"><a href="/">← Back to the public site</a></p>
      </form>
    </main>
  );
}
