import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RolePolicy } from '@fieldfence/engine';
import type { EndpointDef } from '../src/config';
import type { EvidenceKey } from '../src/evidence';
import type { RunContext } from '../src/run';

export interface TestServer { url: string; port: number; close: () => Promise<void>; requests: { url: string; headers: IncomingMessage['headers'] }[]; server: Server }

export async function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<TestServer> {
  const requests: TestServer['requests'] = [];
  const server = createServer((req, res) => { requests.push({ url: req.url ?? '', headers: req.headers }); handler(req, res); });
  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, port, requests, server, close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }) };
}

export const json = (res: ServerResponse, status: number, body: unknown, ct = 'application/json'): void => {
  res.writeHead(status, { 'content-type': ct }); res.end(JSON.stringify(body));
};

export const TARGET_TOKEN = 'target-token-AAAAAAAAAAAAAAAAAAAA';
export const AGENT_TOKEN = 'agent-token-BBBBBBBBBBBBBBBBBBBBBB';
export const evKey = (preview = false): EvidenceKey => ({ key: new Uint8Array(32).fill(7), keyId: '1a2b3c4d', ephemeral: false, preview });

export const POLICY: RolePolicy = { allow: ['id', 'name'], deny: ['secret'] };
export const ep = (o: Partial<EndpointDef> = {}): EndpointDef => ({
  id: 'e1', identity: 's101', path: '/api/x', expected_status: 200, object_access: 'NOT_APPLICABLE', denial_scope: 'OBJECT', policy_key: 'p', ...o,
}) as EndpointDef;
export const ctx = (baseUrl: string, o: Partial<RunContext> = {}): RunContext => ({
  baseUrl, timeoutMs: 1000, maxBodyBytes: 4096, tokens: { s101: TARGET_TOKEN }, policies: { p: POLICY },
  runId: 'run_0123456789abcdef', evidenceKey: evKey(), ...o,
});
