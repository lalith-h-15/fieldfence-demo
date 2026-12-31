#!/usr/bin/env node
// Release-packaging safety check: rejects any database file, .env file, runtime data dir, node_modules, dist, or coverage.
// Usage: node scripts/check-package.mjs <directory-to-check>
import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const target = resolve(process.argv[2] ?? '.');
const FORBIDDEN_DIRS = new Set(['node_modules', 'dist', '.demo', 'data', '.git', 'coverage']);
const FORBIDDEN_FILES = [/^\.env$/i, /\.db$/i, /\.db-(wal|shm|journal)$/i, /\.sqlite3?$/i];
const bad = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(target, full).replace(/\\/g, '/');
    const st = statSync(full);
    if (st.isDirectory()) {
      if (FORBIDDEN_DIRS.has(name)) {
        bad.push(`forbidden directory: ${rel}/`);
        continue;
      }
      walk(full);
    } else if (FORBIDDEN_FILES.some((re) => re.test(name))) {
      bad.push(`forbidden file: ${rel}`);
    }
  }
}

walk(target);
if (bad.length > 0) {
  console.error(`PACKAGE CHECK FAILED (${bad.length} problem(s)):\n  - ` + bad.join('\n  - '));
  process.exit(1);
}
console.log(`package check ok: ${target} contains no database, .env, runtime data, node_modules, dist, or coverage artifacts`);
