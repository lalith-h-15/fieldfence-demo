# Security model

## Assets and trust boundaries

| Boundary | Rule |
|---|---|
| agent → target API | agent holds per-identity target tokens (env vars named in config, never literal values); redirects are never followed (tokens cannot be forwarded); timeouts and a body-size cap apply |
| agent → backend | separate bearer token; never sent to the target; config validation refuses a backend on the same origin as the target |
| browser → backend | session cookie (HttpOnly, SameSite=Strict, `Secure` automatically over HTTPS); CSRF header + Origin check on every state change; strict CSP |
| agent token ≠ dashboard session | different tables, different middlewares; neither works on the other's routes |

| reviewer → decisions | only dashboard sessions can POST a decision; the reviewer is the session's user; `review_decisions` is append-only (trigger); agents can only *read* current ALLOW/BLOCK decisions, which carry no names or notes |
| agent ← decisions | fetched with the agent token, `redirect: manual`, schema-validated, fail-closed (exit 3); decisions can only refine existing policy keys and never contain `*` |
| `/portal` (demo target) | static page, no data, strict CSP (`script-src 'self'`), no `innerHTML`; the token is typed by the user and kept in page memory |

## Secrets handling

* **Agent tokens**: `ffa.<id>.<256-bit random secret>`. Only `sha256(secret)` is stored. Shown exactly once (CLI or dashboard) and unrecoverable. Compared in constant time; unknown-id and wrong-secret responses are identical. Revocation is immediate.
* **Dashboard password**: bcrypt (cost 12). Bootstrap password only creates the first user; it is not logged and is redacted from the System page. A weak-password list and a 12-character minimum apply.
* **Sessions**: random 256-bit id; only its SHA-256 is stored; 12 h TTL (configurable); deleted on logout; open SSE streams of an ended session are closed.
* **Evidence**: the agent never uploads a response body. The contract is a strict schema that *rejects* unknown fields, so a body cannot be smuggled in. Per breach/drift property the backend stores shape metadata (types, lengths, count) and an **HMAC-SHA256 fingerprint keyed by a secret that never leaves the agent computer** (not reversible, not brute-forceable from low-entropy values). Masked previews are off by default.
* Verified by test: the leaked sentinel values and every token are absent from the SQLite file (including the WAL), all API responses, all SSE events, agent output and backend logs.

## Hardening in the backend

* Server-side re-validation of every claimed decision (the backend trusts *facts*, not verdicts) — see CLASSIFICATION.md §4.
* Idempotent, atomic ingest; unique indexes; foreign keys on; WAL; migrations are checksum-guarded (a modified applied migration refuses startup).
* Parameterised SQL everywhere; sort columns come from whitelists; LIKE input is escaped. Tested with injection strings.
* Rate limits: failed agent auth 30/min/IP; submissions 120/min/agent; logins 5 failures/user and 30/IP per 15 min. (In-memory; they reset on restart and are per-process.)
* Body limits (5 MiB), content-type enforcement, request/header timeouts, bounded SSE (client cap, back-pressure drop, DB-cursor design — no unbounded queues).
* Security headers: CSP `default-src 'self'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on API and HTML.
* Errors: safe JSON only; unexpected errors are logged by message and never echoed.
* Startup refuses unsafe configuration (wildcard CORS, weak/short admin password, bad port).
* Default bind is loopback. Binding elsewhere is explicit and the dashboard's System page warns about it.

## What to do for the two-computer demo (never disable auth)

Authentication is always on. See TWO_COMPUTER.md: bind to the LAN IP, open the port only to the agent computer, give each agent its own token, revoke it afterwards.

## Not protected / out of scope (be honest in the room)

* **Plain HTTP on the LAN.** Tokens and the session cookie cross the network unencrypted unless you add TLS (a reverse proxy or an SSH/Tailscale tunnel). Use a trusted network or a tunnel; set `FIELDFENCE_COOKIE_SECURE=true` and `FIELDFENCE_TRUST_PROXY=true` behind a TLS proxy.
* Two dashboard roles exist (`admin` and `reviewer`, migration 3 `user_roles`). `reviewer` sessions can view overview/findings/executions/runs/targets/events, inspect the review queue/history/export, submit Allow/Block/Waive decisions (`POST /reviews`), and (when hosted demo mode is enabled) invoke fixed `/demo/scan` and `/demo/reset` controls. `requireAdmin` blocks `reviewer` sessions (`403 FORBIDDEN`) from `GET /agents`, `POST /agents`, `POST /agents/:id/revoke`, and `GET /system`. Only `admin` can manage agents or view system diagnostics. No per-agent target scoping; no MFA; no general audit log of dashboard actions (only `review_decisions` is append-only).
* Rate limiting is in-memory per process.
* The SQLite file is not encrypted at rest.
* A compromised agent computer can submit *consistent but false* facts (e.g. claim the API was clean). The backend verifies internal consistency and the frozen rules, not the agent's honesty or that it really contacted the target.
* Frozen engine semantics are authoritative; FieldFence finds BOPLA/BFLA/BOLA patterns the policy and manifest describe, not every authorization flaw.
