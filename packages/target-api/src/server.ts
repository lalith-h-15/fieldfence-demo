import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app';
import serializer from './live/serializer';
import type { Identity } from './types';

// Load packages/target-api/.env (never committed). process.loadEnvFile is built into Node >= 20.12.
try { process.loadEnvFile(process.env.TARGET_ENV_FILE ?? join(__dirname, '..', '.env')); } catch { /* fall back to real environment */ }

const need = (k: string): string => {
  const v = process.env[k];
  if (!v || v.length < 24) {
    console.error(`[target-api] ${k} missing or shorter than 24 chars. Run: npm run gen-env -w @fieldfence/target-api`);
    process.exit(1);
  }
  return v;
};
const tokens: Record<Identity['name'], string> = {
  s101: need('TARGET_TOKEN_S101'),
  faculty_a: need('TARGET_TOKEN_FACULTY_A'),
  faculty_b: need('TARGET_TOKEN_FACULTY_B'),
  admin1: need('TARGET_TOKEN_ADMIN1'),
};

const mode = process.env.TARGET_MODE === 'benchmark' ? 'benchmark' : 'demo';
const port = Number(process.env.TARGET_PORT ?? 4100);
const host = process.env.TARGET_HOST ?? '127.0.0.1';

// Report which serializer build is live. Read the SOURCE file (what the developer edited) at startup.
const liveSrc = readFileSync(join(__dirname, 'live', 'serializer.ts'), 'utf-8');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const variantHash = (v: string) => sha(readFileSync(join(__dirname, 'variants', `serializer.${v}.ts`), 'utf-8'));
const h = sha(liveSrc);
const features = [
  /out\.risk_flag\s*=/.test(liveSrc) ? 'risk_flag' : null,
  /out\.grade_explanation\s*=/.test(liveSrc) ? 'grade_explanation' : null,
].filter(Boolean);
const version = h === variantHash('v1') ? 'v1' : h === variantHash('v2') ? 'v2' : 'custom';

const app = createApp({ serializer, tokens, seeded: mode === 'benchmark', meta: { version, added_fields: features, serializer_sha256: h } });
app.listen(port, host, () => {
  console.log(`[target-api] listening on http://${host}:${port}  mode=${mode}  serializer=${version} added_fields=[${features.join(',')}]`);
});
