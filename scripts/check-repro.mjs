#!/usr/bin/env node
// Builds the dashboard twice from clean and compares a hash of every output file. SAME-MACHINE check only: it shows the build has no
// timestamps/randomness of its own; it does not prove two different machines or Node/npm versions produce identical bytes.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../packages/dashboard');
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; }).sort();
const hashes = [];
for (let i = 0; i < 2; i++) {
  rmSync(join(dir, 'dist'), { recursive: true, force: true });
  const r = spawnSync('npm', ['run', 'build'], { cwd: dir, encoding: 'utf-8' });
  if (r.status !== 0) { console.error('dashboard build failed'); process.exit(1); }
  const h = createHash('sha256'); for (const f of walk(join(dir, 'dist'))) h.update(f.slice(dir.length) + '\0').update(readFileSync(f));
  hashes.push(h.digest('hex')); console.log(`build ${i + 1}: ${hashes[i]}`);
}
if (hashes[0] !== hashes[1]) { console.error('NOT reproducible on this machine'); process.exit(1); }
console.log('dashboard build is identical across two clean builds on this machine');
