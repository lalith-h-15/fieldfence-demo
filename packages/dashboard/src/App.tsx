import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { api, ApiError } from './api';
import { Layout } from './Layout';
import { LiveProvider } from './live';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { FindingDetail, Findings } from './pages/Findings';
import { ExecutionDetail, Executions } from './pages/Executions';
import { Agents } from './pages/Agents';
import { Review } from './pages/Review';
import { Settings } from './pages/Settings';
import { Empty, Loading } from './ui';

type Role = 'admin' | 'reviewer';
type DemoInfo = { enabled: boolean; synthetic?: boolean; resets_on_restart?: boolean; reviewer_username?: string; reviewer_hint?: string | null };
type Auth = { state: 'checking' } | { state: 'out' } | { state: 'in'; user: string; role: Role } | { state: 'down' };

export function App({ Router = BrowserRouter }: { Router?: React.ComponentType<{ children: React.ReactNode }> }) {
  const [auth, setAuth] = useState<Auth>({ state: 'checking' });
  const [demo, setDemo] = useState<DemoInfo>({ enabled: false });
  const check = useCallback(() => {
    api<DemoInfo>('/demo/info').then(setDemo).catch(() => setDemo({ enabled: false }));
    api<{ user: { username: string; role?: Role } }>('/auth/me').then((r) => setAuth({ state: 'in', user: r.user.username, role: r.user.role === 'reviewer' ? 'reviewer' : 'admin' }))
      .catch((e: unknown) => setAuth(e instanceof ApiError && e.status === 401 ? { state: 'out' } : { state: 'down' }));
  }, []);
  useEffect(check, [check]);
  // Any 401 from any call means the session ended (expired, logged out elsewhere): go back to the sign-in page.
  useEffect(() => { const f = () => setAuth((a) => (a.state === 'in' ? { state: 'out' } : a)); window.addEventListener('fieldfence:unauthenticated', f); return () => window.removeEventListener('fieldfence:unauthenticated', f); }, []);
  const logout = useCallback(async () => { try { await api('/auth/logout', { method: 'POST', body: {} }); } finally { setAuth({ state: 'out' }); } }, []);

  if (auth.state === 'checking') return <div className="center"><Loading what="session" /></div>;
  if (auth.state === 'down') return <div className="center"><div role="alert" className="state state-error"><strong>Backend unreachable.</strong> Check that the FieldFence backend is running. <button type="button" onClick={() => { setAuth({ state: 'checking' }); check(); }}>Retry</button></div></div>;
  if (auth.state === 'out') return <Login demo={demo} onSuccess={(user, role) => setAuth({ state: 'in', user, role: role === 'reviewer' ? 'reviewer' : 'admin' })} />;
  return (
    <LiveProvider>
      <Router>
        <Routes>
          <Route element={<Layout user={auth.user} role={auth.role} demo={demo.enabled} onLogout={logout} />}>
            <Route index element={<Overview demo={demo.enabled} />} />
            <Route path="findings" element={<Findings />} /><Route path="findings/:id" element={<FindingDetail />} />
            <Route path="review" element={<Review />} />
            <Route path="executions" element={<Executions />} /><Route path="executions/:id" element={<ExecutionDetail />} />
            {auth.role === 'admin' && <Route path="agents" element={<Agents />} />}
            {auth.role === 'admin' && <Route path="settings" element={<Settings />} />}
            <Route path="*" element={<Empty title="Page not found" />} />
          </Route>
        </Routes>
      </Router>
    </LiveProvider>
  );
}
