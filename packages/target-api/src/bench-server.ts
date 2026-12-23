// Benchmark helper: starts TWO seeded targets at once, one per serializer variant
// (v1 on TARGET_BENCH_V1_PORT=4101, v2 on TARGET_BENCH_V2_PORT=4102), so the agent can replay all 62
// frozen manifest executions over real HTTP. This is NOT the demo server; it never reads the live serializer.
import { join } from 'node:path';
import { createApp } from './app';
import v1 from './variants/serializer.v1';
import v2 from './variants/serializer.v2';
import type { Identity } from './types';

try { process.loadEnvFile(join(__dirname, '..', '.env')); } catch { /* use real environment */ }

const need = (k: string): string => {
  const v = process.env[k];
  if (!v || v.length < 24) { console.error(`[bench-server] ${k} missing or shorter than 24 chars. Run: npm run gen-env -w @fieldfence/target-api`); process.exit(1); }
  return v;
};
const tokens: Record<Identity['name'], string> = {
  s101: need('TARGET_TOKEN_S101'), faculty_a: need('TARGET_TOKEN_FACULTY_A'),
  faculty_b: need('TARGET_TOKEN_FACULTY_B'), admin1: need('TARGET_TOKEN_ADMIN1'),
};
const host = process.env.TARGET_HOST ?? '127.0.0.1';
for (const [name, ser, port] of [['v1', v1, Number(process.env.TARGET_BENCH_V1_PORT ?? 4101)], ['v2', v2, Number(process.env.TARGET_BENCH_V2_PORT ?? 4102)]] as const) {
  createApp({ serializer: ser, tokens, seeded: true, meta: { version: name } })
    .listen(port, host, () => console.log(`[bench-server] ${name} listening on http://${host}:${port} mode=benchmark`));
}
