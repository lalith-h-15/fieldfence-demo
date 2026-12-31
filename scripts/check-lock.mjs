#!/usr/bin/env node
// Install-integrity check: every third-party package in package-lock.json must be pinned with an integrity hash and resolve from the npm registry
// (no git URLs, no plain http, no local tarballs). It does not prove the packages are safe; it proves `npm ci` installs exactly what was locked.
import { readFileSync } from 'node:fs';
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf-8'));
const bad = [];
let n = 0;
for (const [path, p] of Object.entries(lock.packages ?? {})) {
  if (!path.startsWith('node_modules/') || p.link) continue; n++;
  if (!p.integrity || !/^sha(256|384|512)-/.test(p.integrity)) bad.push(`${path}: missing/unsupported integrity`);
  if (!p.resolved || !p.resolved.startsWith('https://registry.npmjs.org/')) bad.push(`${path}: resolves outside the npm registry (${p.resolved ?? 'none'})`);
}
if (lock.lockfileVersion < 3) bad.push(`lockfileVersion ${lock.lockfileVersion} < 3`);
if (bad.length) { console.error(`LOCK CHECK FAILED (${bad.length})\n` + bad.slice(0, 20).join('\n')); process.exit(1); }
console.log(`lock check ok: ${n} packages, all pinned with integrity hashes and resolved from registry.npmjs.org`);
