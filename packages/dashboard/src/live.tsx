// Live-update layer. One EventSource per signed-in session. The server is the source of truth: events only tell pages WHEN to re-read
// (REST), so a missed event can never leave the UI wrong - on reconnect, reset or a gap we simply refetch everything.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Mode } from './types';

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
interface LiveCtx { status: LiveStatus; tick: number; lastEventAt: string | null; lastSeq: number | null; mode: Mode; setMode: (m: Mode) => void; lastRun: { run_label?: string; findings?: number } | null }
const Ctx = createContext<LiveCtx | null>(null);
const NAMED = ['hello', 'reset', 'run.ingested', 'finding.created', 'agent.created', 'agent.revoked', 'review.decided'] as const;

export interface EventSourceLike { addEventListener(t: string, f: (e: MessageEvent) => void): void; close(): void; onerror: ((e: Event) => void) | null; onopen: ((e: Event) => void) | null; readyState: number }
export type EventSourceFactory = (url: string) => EventSourceLike;
const defaultFactory: EventSourceFactory = (url) => new EventSource(url) as unknown as EventSourceLike;

export function LiveProvider({ children, factory = defaultFactory, debounceMs = 250, baseBackoffMs = 1000 }: { children: ReactNode; factory?: EventSourceFactory; debounceMs?: number; baseBackoffMs?: number }) {
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [tick, setTick] = useState(0);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const [lastSeq, setLastSeq] = useState<number | null>(null);
  const [lastRun, setLastRun] = useState<LiveCtx['lastRun']>(null);
  const [mode, setModeState] = useState<Mode>(() => { try { const m = sessionStorage.getItem('ff-mode'); return m === 'benchmark' || m === 'all' ? m : 'run'; } catch { return 'run'; } });
  const setMode = useCallback((m: Mode) => { setModeState(m); try { sessionStorage.setItem('ff-mode', m); } catch { /* storage unavailable */ } }, []);
  const seqRef = useRef<number | null>(null);

  useEffect(() => {
    let es: EventSourceLike | null = null; let stopped = false; let retry: ReturnType<typeof setTimeout> | undefined; let attempt = 0;
    let debounce: ReturnType<typeof setTimeout> | undefined; let everConnected = false;
    const bump = () => { clearTimeout(debounce); debounce = setTimeout(() => setTick((t) => t + 1), debounceMs); };

    const connect = () => {
      if (stopped) return;
      const resume = seqRef.current;
      es = factory('/api/v1/events' + (resume !== null ? `?lastEventId=${resume}` : ''));
      es.onopen = () => { attempt = 0; setStatus('live'); };
      for (const name of NAMED) es.addEventListener(name, (e) => {
        setStatus('live'); setLastEventAt(new Date().toISOString());
        let data: { current_seq?: number; seq?: number; run_label?: string; findings?: number } = {};
        try { data = JSON.parse(e.data); } catch { /* ignore malformed frame */ }
        const id = (e as MessageEvent & { lastEventId?: string }).lastEventId;
        const seq = typeof data.seq === 'number' ? data.seq : id ? Number(id) : data.current_seq;
        if (typeof seq === 'number' && Number.isFinite(seq)) { seqRef.current = seq; setLastSeq(seq); }
        if (name === 'hello') { if (everConnected) bump(); everConnected = true; return; } // after a reconnect without replay, re-read everything
        if (name === 'reset') { bump(); return; }
        if (name === 'run.ingested') setLastRun({ run_label: data.run_label, findings: data.findings });
        bump();
      });
      es.onerror = () => {
        // Native EventSource retries by itself while CONNECTING; if it gave up (CLOSED, e.g. server restarted / 5xx) we reconnect with backoff.
        setStatus(attempt === 0 && es?.readyState !== 2 ? 'reconnecting' : 'offline');
        if (es?.readyState === 2) { es.close(); es = null; attempt++; clearTimeout(retry); retry = setTimeout(() => { setStatus('reconnecting'); connect(); }, Math.min(30_000, baseBackoffMs * 2 ** Math.min(attempt, 5))); }
        else setStatus('reconnecting');
      };
    };
    connect();
    return () => { stopped = true; clearTimeout(retry); clearTimeout(debounce); es?.close(); };
  }, [factory, debounceMs, baseBackoffMs]);

  // When the connection comes back after an outage, any event may have been missed beyond replay: refetch everything once.
  const prev = useRef<LiveStatus>('connecting');
  useEffect(() => { if (status === 'live' && (prev.current === 'reconnecting' || prev.current === 'offline')) setTick((t) => t + 1); prev.current = status; }, [status]);

  const value = useMemo(() => ({ status, tick, lastEventAt, lastSeq, mode, setMode, lastRun }), [status, tick, lastEventAt, lastSeq, mode, setMode, lastRun]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export function useLive(): LiveCtx { const c = useContext(Ctx); if (!c) throw new Error('useLive outside LiveProvider'); return c; }
