# FieldFence Revision 8 — Final Refinement

Base: Revision 7 (`fieldfence-revision-7.zip`, preserved unchanged). Engine Revision 2.3.5 untouched; frozen-file SHA-256 check passes. No new dependencies. Nothing deployed or pushed.

## Summary of Changes

1. **Per-DemoRun ephemeral evidence key (`packages/backend/src/demo/engine.ts`)**
   - Replaced the hardcoded `EVIDENCE` constant with `createEphemeralEvidenceKey()`, which delegates to `@fieldfence/agent`'s `resolveEvidenceKey({}, 'FIELDFENCE_DEMO_EVIDENCE_KEY', false)`.
   - Generates 32 cryptographically random bytes via Node.js `crypto.randomBytes(32)`, unique `keyId` (`ephemeral-<8 hex>`), `ephemeral: true`, and `preview: false`.
   - Generated once per `DemoRun` instance and reused across all scans (`baseline`, `evaluate`, `recheck`) within that run.
   - Zeroed (`key.fill(0)`) and cleared (`this.evidenceKey = null`) in `DemoRun.destroy()`, along with `tokens`, `lastSub`, and `loaded`.
   - Guarded `advance()`, `scan()`, and `probe()` against destroyed/expired runs via `assertAlive()` (`404 NOT_FOUND`), including checking `assertAlive()` after async awaits before committing `this.stages.push(stage)`, incrementing `this.next`, touching `this.db`, or returning results.
   - Added `destroyed` flag so `DemoRun.destroy()` is strictly idempotent and prevents an in-flight `advance()` catch block from marking a destroyed run as `failed` or logging spurious stage failures.
   - Updated `DemoManager.reset(id)` to reject reset with `409 DEMO_BUSY` while `r.busy` is true (matching `sweep()` and `advance()`), avoiding destruction during active stage execution while preserving normal idempotent reset for idle runs.
   - Removed raw internal error message interpolation from `DemoRun.advance()` activity logs so stack traces, internal paths, or secret substrings are never exposed in logs or error responses.

2. **Targeted security & lifecycle tests (`packages/backend/test/public-demo.test.ts`)**
   - Added test: `ephemeral evidence keys: unique per run, reused across scans, verifiable, cleared on destroy, never leaked` (checks 32-byte key length, `ephemeral: true`, `preview: false`, `ephemeral-[0-9a-f]{8}` format, reuse across all 3 scans, HMAC-SHA256 verification of finding evidence fingerprints across violation & remediation stages, non-leakage in hex/base64/base64url across all API responses and logs, distinct keys/keyIds across independent runs, and zeroing/nulling on `reset`).
   - Added test: `failed demo run does not affect concurrent runs and does not leak internal error details` (verifies `500 DEMO_STAGE_FAILED`, no internal path/secret leakage in response or event log, and isolation of concurrent healthy runs).
   - Added test: `reset during active stage returns 409 DEMO_BUSY; idle reset cleans up and concurrent runs stay unaffected` (verifies `409 DEMO_BUSY`, in-flight stage completes cleanly, concurrent healthy run unaffected, idle reset returns `200`, key zeroed/cleared, idempotent `destroy()` and repeated reset).
   - Added test: `in-flight advance cannot commit stage or return success if run is destroyed mid-execution` (verifies `closeAll()` during active `advance()` causes `404 NOT_FOUND`, `stages.length === 0`, `next === 0`, `failed === false`, and cleared/zeroed evidence key).

3. **Accessibility, responsive UI & cross-platform casing fix**
   - `packages/dashboard/src/site/TopologySection.tsx` (renamed from `Topology.tsx` to fix Windows/case-insensitive collision with `topology.ts`):
     - Added arrow-key (`ArrowRight`/`ArrowDown`/`ArrowLeft`/`ArrowUp`/`Home`/`End`) keyboard navigation between topology nodes.
     - Added `role="img"` and descriptive `aria-label` on each SVG edge including direction, label, and active/status text.
     - Disabled animated packet circles when `prefers-reduced-motion: reduce` is active (complements existing CSS rule).
   - `packages/dashboard/src/site/AnalyticsSection.tsx` (renamed from `Analytics.tsx` to fix Windows/case-insensitive collision with `analytics.ts`).
   - Updated imports in `packages/dashboard/src/site/Demo.tsx` and `packages/dashboard/test/topology.test.tsx`.
   - `packages/dashboard/src/site/site.css`:
     - Improved timestamp contrast (`#66759b` → `#8d9cc4`) in `.log-line time` and `.np-events time`.
     - Kept textual node status labels visible on narrow screens (`<= 720px`) instead of hiding `.fl-state`, so status does not rely on colour alone.
   - `packages/dashboard/test/topology.test.tsx`:
     - Expanded keyboard & ARIA test to cover arrow-key navigation and SVG edge `role`/`aria-label`.

4. **Windows compatibility for mutation harnesses**
   - `packages/backend/scripts/mutation.js` and `packages/agent/scripts/mutation.js`: enabled `shell: process.platform === 'win32'` for `spawnSync('npx', ...)` and guarded `(r.stdout || '') + (r.stderr || '')` so both mutation suites execute cleanly on Windows.

## Verification Results (actual executed counts)

| Check | Result |
|---|---|
| Frozen engine `SHA256SUMS` | PASS (original Revision 2.3.5 ZIP not provided via `FIELDFENCE_ORIGINAL_ZIP` — SKIP) |
| Secrets scan | PASS |
| `check:lock` | PASS (257 packages, pinned integrity hashes, `registry.npmjs.org`) |
| `npm run typecheck` (all 7 workspaces) | PASS |
| `@fieldfence/engine` tests | 62 pass, 0 fail, 0 skipped |
| `@fieldfence/contract` tests | 8 pass, 0 fail, 0 skipped |
| `@fieldfence/target-api` tests | 27 pass, 0 fail, 0 skipped |
| `@fieldfence/agent` tests | 77 pass, 0 fail, 0 skipped |
| `@fieldfence/backend` tests | 120 pass, 0 fail, 1 skipped (`SEC-04: mode 600`, POSIX file permission check on Windows) |
| `@fieldfence/dashboard` tests | 46 pass, 0 fail, 0 skipped (3 test files) |
| `npm run build` (dashboard + backend bundle) | PASS (2 existing esbuild `require.resolve` warnings) |
| `@fieldfence/e2e` tests | 22 pass, 0 fail, 0 skipped (includes full 7-stage public demo lifecycle, topology, and analytics) |
| Backend mutation tests | 52 evaluated, 52 killed, 0 survived, 0 skipped |
| Agent mutation tests | 44 evaluated, 42 killed, 0 survived, 2 equivalent, 0 skipped |

## Exact Files Modified

- `packages/backend/src/demo/engine.ts`
- `packages/backend/test/public-demo.test.ts`
- `packages/backend/scripts/mutation.js`
- `packages/agent/scripts/mutation.js`
- `packages/dashboard/src/site/Demo.tsx`
- `packages/dashboard/src/site/site.css`
- `packages/dashboard/test/topology.test.tsx`
- `packages/dashboard/src/site/Topology.tsx` → renamed to `packages/dashboard/src/site/TopologySection.tsx`
- `packages/dashboard/src/site/Analytics.tsx` → renamed to `packages/dashboard/src/site/AnalyticsSection.tsx`
- Added: `REVISION_8_REPORT.md`

## Remaining Limitations

- Original Revision 2.3.5 ZIP was not supplied (`FIELDFENCE_ORIGINAL_ZIP`), so frozen files were verified against `packages/engine/frozen/SHA256SUMS` only.
- `SEC-04` (SQLite file mode `600`) is skipped on Windows because POSIX file permissions do not apply.
- Real physical mobile devices, Safari/Firefox, and assistive screen readers were not manually tested in this session.
- `packages/dashboard` component tests use hand-written fixtures; live-data consistency is verified by `@fieldfence/e2e`.
- The `PUBLIC_DEMO` topology represents this isolated demo run, not real production network traffic.
