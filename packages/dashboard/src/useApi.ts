import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { useLive } from './live';

export interface ApiState<T> { data: T | null; error: ApiError | null; loading: boolean; refreshing: boolean; reload: () => void }

/** GET a path; refetches whenever the live layer ticks (new events, reconnect). Keeps stale data on screen while refreshing. */
export function useApi<T>(path: string | null): ApiState<T> {
  const { tick } = useLive();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const [refreshing, setRefreshing] = useState(false);
  const [nonce, setNonce] = useState(0);
  const seen = useRef<string | null>(null);

  useEffect(() => {
    if (path === null) { setLoading(false); return; }
    const ac = new AbortController();
    const first = seen.current !== path; seen.current = path;
    if (first) { setLoading(true); setData(null); } else setRefreshing(true);
    api<T>(path, { signal: ac.signal })
      .then((d) => { setData(d); setError(null); })
      .catch((e: unknown) => { if ((e as Error).name !== 'AbortError') setError(e instanceof ApiError ? e : new ApiError(0, 'UNKNOWN', 'Unexpected error.')); })
      .finally(() => { if (!ac.signal.aborted) { setLoading(false); setRefreshing(false); } });
    return () => ac.abort();
  }, [path, tick, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, loading, refreshing, reload };
}
