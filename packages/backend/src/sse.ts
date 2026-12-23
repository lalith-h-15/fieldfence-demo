// Server-Sent Events hub. The database is the source of truth: a client holds only a cursor (the last seq it was sent) and
// every flush reads "events after cursor" from SQLite. There is no in-memory queue, so memory use is bounded by the number
// of connected clients, and replay after a reconnect/restart is the same code path as live delivery.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Db } from './db';
import { eventsAfter, maxSeq, minSeq } from './events';

interface Client { res: ServerResponse; cursor: number; flushing: boolean; again: boolean; dead: boolean; valid: () => boolean }

const BATCH = 200;
const DRAIN_TIMEOUT_MS = 10_000;

export class SseHub {
  private clients = new Set<Client>();
  private timer: NodeJS.Timeout;
  constructor(private readonly db: Db, private readonly maxClients: number, heartbeatMs = 15_000) {
    this.timer = setInterval(() => {
      for (const c of [...this.clients]) {
        if (!c.valid()) { this.drop(c); continue; } // session logged out / expired / revoked: stop streaming to it
        this.raw(c, ': ping\n\n');
      }
    }, heartbeatMs);
    this.timer.unref();
  }
  get size(): number { return this.clients.size; }

  /** Parses the resume cursor from Last-Event-ID (sent automatically by EventSource) or ?lastEventId=. */
  static cursorFrom(req: IncomingMessage, query: unknown): number | null {
    const h = req.headers['last-event-id'];
    const q = typeof query === 'string' ? query : undefined;
    const raw = (Array.isArray(h) ? h[0] : h) ?? q;
    if (raw === undefined || raw === '') return null;
    return /^\d{1,15}$/.test(raw) ? Number(raw) : null;
  }

  attach(req: IncomingMessage, res: ServerResponse, lastId: number | null, valid: () => boolean = () => true): boolean {
    if (this.clients.size >= this.maxClients) return false;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 3000\n\n');
    const top = maxSeq(this.db);
    const client: Client = { res, cursor: top, flushing: false, again: false, dead: false, valid };

    if (lastId === null) {
      // First connection: no replay. The client loads current state over REST and learns the cursor from this event.
      this.raw(client, `event: hello\ndata: ${JSON.stringify({ current_seq: top })}\n\n`);
    } else if (lastId > top || (minSeq(this.db) > 0 && lastId < minSeq(this.db) - 1)) {
      // The cursor is from a different/reset database, or the events it needs were pruned: replay is impossible.
      // Tell the client to reconcile over REST; the id: moves its cursor so this does not repeat on the next reconnect.
      this.raw(client, `id: ${top}\nevent: reset\ndata: ${JSON.stringify({ reason: lastId > top ? 'cursor_ahead' : 'events_pruned', current_seq: top })}\n\n`);
    } else {
      client.cursor = lastId; // replay everything the client missed
    }
    this.clients.add(client);
    const drop = () => { client.dead = true; this.clients.delete(client); };
    res.on('close', drop); res.on('error', drop); req.on('aborted', drop);
    void this.flush(client);
    return true;
  }

  /** Called after a transaction that appended events has committed. */
  notify(): void { for (const c of this.clients) void this.flush(c); }

  private raw(c: Client, chunk: string): boolean {
    if (c.dead || c.res.writableEnded || c.res.destroyed) return false;
    try { return c.res.write(chunk); } catch { c.dead = true; this.clients.delete(c); return false; }
  }

  private async flush(c: Client): Promise<void> {
    if (c.flushing) { c.again = true; return; }
    c.flushing = true;
    try {
      do {
        c.again = false;
        for (;;) {
          if (c.dead) return;
          const batch = eventsAfter(this.db, c.cursor, BATCH);
          if (batch.length === 0) break;
          for (const e of batch) {
            const ok = this.raw(c, `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify({ seq: e.seq, uid: e.uid, type: e.type, created_at: e.created_at, ...e.payload })}\n\n`);
            c.cursor = e.seq;
            if (!ok && !c.dead) { // kernel buffer full: wait for drain, but never indefinitely (slow-client protection)
              const drained = await new Promise<boolean>((resolve) => {
                const t = setTimeout(() => { c.res.off('drain', onDrain); resolve(false); }, DRAIN_TIMEOUT_MS);
                const onDrain = () => { clearTimeout(t); resolve(true); };
                c.res.once('drain', onDrain);
              });
              if (!drained) { this.drop(c); return; }
            }
          }
        }
      } while (c.again);
    } finally { c.flushing = false; }
  }

  private drop(c: Client): void { c.dead = true; this.clients.delete(c); try { c.res.destroy(); } catch { /* already gone */ } }

  close(): void {
    clearInterval(this.timer);
    for (const c of this.clients) { try { c.res.end(); } catch { /* ignore */ } }
    this.clients.clear();
  }
}
