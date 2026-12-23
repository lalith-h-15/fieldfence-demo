import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app';
import v1 from '../src/variants/serializer.v1';
import v2 from '../src/variants/serializer.v2';
import type { Identity, Serializer } from '../src/types';

export const VARIANTS: Record<'v1' | 'v2', Serializer> = { v1, v2 };
export type Tokens = Record<Identity['name'], string>;

export const makeTokens = (): Tokens => ({
  s101: randomBytes(16).toString('hex'), faculty_a: randomBytes(16).toString('hex'),
  faculty_b: randomBytes(16).toString('hex'), admin1: randomBytes(16).toString('hex'),
});

export interface Running { base: string; tokens: Tokens; close(): Promise<void>; }

export async function start(serializer: Serializer, seeded: boolean): Promise<Running> {
  const tokens = makeTokens();
  const app = createApp({ serializer, tokens, seeded });
  const server: Server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, tokens, close: () => new Promise((r) => server.close(() => r())) };
}

export interface Got { status: number; headers: Record<string, string>; body: unknown; }
/** A REAL HTTP request, exactly what the agent will do in Milestone 3. */
export async function get(r: Running, path: string, who?: Identity['name'], rawAuth?: string): Promise<Got> {
  const headers: Record<string, string> = {};
  if (who) headers.authorization = `Bearer ${r.tokens[who]}`;
  if (rawAuth) headers.authorization = rawAuth;
  const res = await fetch(r.base + path, { headers });
  const h: Record<string, string> = {};
  res.headers.forEach((v, k) => { h[k] = v; });
  return { status: res.status, headers: h, body: await res.json().catch(() => null) };
}
