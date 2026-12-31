# Threat Model

This document summarizes the implemented security boundaries, key threats, mitigations, and explicit out-of-scope risks for FieldFence Revision 8, based directly on the repository source code.

## Assets

1. **Target API credentials** — per-identity bearer tokens held by `@fieldfence/agent` (referenced via env var names in config, never literal values in policy/config files).
2. **Agent ingest credentials** — `ffa.<agent_id>.<256-bit secret>` tokens; only `sha256(secret)` is persisted in SQLite.
3. **Dashboard sessions & admin password** — 256-bit random session IDs (SHA-256 hash stored); passwords hashed with `bcryptjs` (cost 12).
4. **Target API response values** — sensitive fields discovered during scans must never leave the agent in raw form.
5. **Evidence signing keys** — HMAC-SHA256 keys used to fingerprint property values.
6. **Frozen decision integrity** — the 8 files in `packages/engine/frozen/` verified against `SHA256SUMS`.

## Trust Boundaries

| Boundary | Enforcement in Code |
|---|---|
| Agent → Target API | `redirect: 'manual'`, request timeout, declared + streamed body size caps (`packages/agent/src/http.ts`). |
| Agent → Backend | Separate bearer token (`requireAgent`); same-origin target/backend URLs refused; strict Zod contract (`RunSubmissionSchema`). |
| Browser → Backend (`/api/v1/*`) | `HttpOnly`, `SameSite=Strict`, `Secure` (auto over HTTPS) session cookie, `x-fieldfence-csrf: 1` header, Origin check, strict CSP. |
| Public Demo (`/api/public/v1/*`) | Separate Express router mounted before `/api/v1`; reads/sets no cookies; cannot access production DB tables, agents, or review queue; CSRF header + Origin check on POST; rate-limited (8 starts/min/IP, 120 advances/min/IP, max 4 concurrent runs). |
| Public Demo Run ↔ Run | Each `DemoRun` owns its own loopback `@fieldfence/target-api` server, random tokens, temporary config dir, `:memory:` SQLite DB, and 32-byte ephemeral evidence key. |

## Evidence & Signing Key Lifecycle (Revision 8)

- **CLI agent (`@fieldfence/agent`)**: `resolveEvidenceKey(env, name, preview)` requires `>=32` characters if configured, otherwise generates 32 random bytes with `keyId: "ephemeral-<8 hex>"`, `ephemeral: true`.
- **Public demo (`packages/backend/src/demo/engine.ts`)**: `createEphemeralEvidenceKey()` generates a fresh 32-byte random key (`ephemeral: true`, `preview: false`) **once per `DemoRun`**. It is reused across all scans in that run (`baseline`, `evaluate`, `recheck`) so fingerprints remain consistent and verifiable within the run.
- **Destruction**: On `DemoRun.destroy()` (triggered by idle/max-age sweep, idle reset, or shutdown), `destroyed` is set to `true`, `evidenceKey.key.fill(0)` zeroes the key bytes in memory, `evidenceKey` is nulled, and tokens/config/server/DB references are released.
- **Non-leakage**: Raw evidence keys, target tokens, and agent tokens are tested to confirm they never appear in public API responses or activity logs.

## Public Demo Lifecycle & Concurrency

- `advance()` and `reset()` guard against concurrent mutation using `r.busy`.
- Attempting `POST /api/public/v1/demo/runs/:id/reset` while a stage is executing returns `409 DEMO_BUSY` rather than destroying resources mid-flight.
- `sweep()` skips busy runs.
- `assertAlive()` runs before and after async operations (`runAll`, `probe`, `runStage`) so a run destroyed during shutdown (`closeAll()`) cannot commit a stage, increment `next`, write to a closed DB, or log spurious failures.
- Error responses use `HttpError` and safe generic messages (`500 DEMO_STAGE_FAILED` without raw exception text or paths).

## Key Threats & Mitigations

| Threat | Mitigation |
|---|---|
| Malicious/buggy agent falsifies verdicts | Backend `checkSubmission()` re-derives every observation decision and verdict from frozen rules before ingest. |
| Raw leaked values smuggled in submissions | `RunSubmissionSchema` uses `.strict()` Zod objects; unknown fields (e.g. `body`, `headers`) are rejected with `400`. |
| Rainbow-table brute-force of low-entropy values | Fingerprints use keyed HMAC-SHA256 instead of bare SHA-256. |
| CSRF / cross-origin abuse | Custom `x-fieldfence-csrf: 1` header + Origin allowlist + `SameSite=Strict` cookies. |
| SQL injection | Parameterized SQL statements throughout; whitelisted sort columns. |
| Denial of service on public demo | 1 kB JSON body limit, per-IP rate limits, 4-run concurrency cap (`503 DEMO_BUSY`), idle (10 min) and max-age (30 min) expiry. |

## Out of Scope / Honest Limitations

- A compromised agent host can submit internally *consistent* fabricated facts; the backend verifies rule consistency, not network reality.
- In-memory rate limiters reset on restart and are per-process.
- SQLite files are not encrypted at rest.
- Single dashboard role (`admin`); no MFA or separate per-agent target scoping in Revision 8.
- Plain HTTP exposes tokens/cookies unless terminated behind TLS (e.g., Render/reverse proxy with `FIELDFENCE_TRUST_PROXY=true`).
