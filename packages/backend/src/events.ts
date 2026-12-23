// Durable, ordered event log. The events table IS the source of truth: an event is inserted in the same transaction as
// the data it describes, and only afterwards are connected clients told to read it. Nothing is queued in memory.
import { randomUUID } from 'node:crypto';
import type { Db } from './db';

export type EventType = 'run.ingested' | 'finding.created' | 'agent.created' | 'agent.revoked' | 'review.decided';
export interface StoredEvent { seq: number; uid: string; type: EventType; created_at: string; payload: Record<string, unknown> }

export function appendEvent(db: Db, type: EventType, payload: Record<string, unknown>): number {
  const r = db.prepare('INSERT INTO events (uid, type, created_at, payload) VALUES (?, ?, ?, ?)').run(randomUUID(), type, new Date().toISOString(), JSON.stringify(payload));
  return Number(r.lastInsertRowid);
}

interface Row { seq: number; uid: string; type: EventType; created_at: string; payload: string }
const parse = (r: Row): StoredEvent => ({ seq: r.seq, uid: r.uid, type: r.type, created_at: r.created_at, payload: JSON.parse(r.payload) as Record<string, unknown> });

export function eventsAfter(db: Db, seq: number, limit: number): StoredEvent[] {
  return (db.prepare('SELECT seq, uid, type, created_at, payload FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?').all(seq, limit) as unknown as Row[]).map(parse);
}
export function maxSeq(db: Db): number {
  return (db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM events').get() as { m: number }).m;
}
export function minSeq(db: Db): number {
  return (db.prepare('SELECT COALESCE(MIN(seq), 0) AS m FROM events').get() as { m: number }).m;
}
/** Keeps only the newest `keep` events so the table cannot grow without bound. Returns rows removed. */
export function pruneEvents(db: Db, keep: number): number {
  const top = maxSeq(db);
  if (top <= keep) return 0;
  return Number(db.prepare('DELETE FROM events WHERE seq <= ?').run(top - keep).changes);
}
