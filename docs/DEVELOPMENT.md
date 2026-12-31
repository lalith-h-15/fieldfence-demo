# Development Guide

## Prerequisites

- Node.js `>=22.5` (tested on Node 22.x and Node 24.x; uses built-in `node:sqlite`)
- npm (workspace-enabled)
- Optional: Docker for container builds

## Setup

```bash
npm ci
```

Always use `npm ci` to keep dependencies reproducible against the pinned `package-lock.json`.

## Workspace Commands

| Command | Description |
|---|---|
| `npm run typecheck` | Run `tsc --noEmit` in every workspace |
| `npm run build` | Build `@fieldfence/dashboard` (Vite) and `@fieldfence/backend` (esbuild) |
| `npm test` | Run tests in all workspaces (including e2e) |
| `npm run verify` | Frozen SHA-256 check, secrets scan, lockfile check, typecheck, all unit tests, build, and e2e |
| `npm run verify -- --quick` | Same as `verify`, skipping e2e |
| `npm run check:lock` | Verify pinned integrity hashes and `registry.npmjs.org` source |
| `npm run check:package` | Ensure no DB, `.env`, runtime data, `node_modules`, `dist`, or `coverage` artifacts exist |
| `npm run mutation -w @fieldfence/backend` | Run backend mutation harness (restores originals byte-for-byte) |
| `npm run mutation -w @fieldfence/agent` | Run agent mutation harness (restores originals byte-for-byte) |

## Frozen Engine Rule

The 8 files inside `packages/engine/frozen/` are **immutable** (Revision 2.3.5). Never edit them. Every run of `npm run verify` checks their hashes against `packages/engine/frozen/SHA256SUMS`.

If you also have the original Revision 2.3.5 ZIP locally, set `FIELDFENCE_ORIGINAL_ZIP=/path/to/zip` when running `npm run verify` to cross-check against the archive directly.

## Cross-Platform Notes

- On Windows, filenames in `packages/dashboard/src/site/` avoid casing collisions (`TopologySection.tsx` / `topology.ts` and `AnalyticsSection.tsx` / `analytics.ts`). Keep new component filenames distinct ignoring case.
- `SEC-04` (SQLite file mode `600`) is automatically skipped on Windows because POSIX file permissions do not apply.
- Mutation harnesses (`packages/backend/scripts/mutation.js` and `packages/agent/scripts/mutation.js`) enable `shell: process.platform === 'win32'` when invoking `npx`.
- `.gitattributes` enforces LF line endings for source, config, and frozen engine files.
