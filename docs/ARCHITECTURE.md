# Architecture

```
 Computer A (developer laptop)                         Computer B (security/QA screen)
┌───────────────────────────────┐                     ┌─────────────────────────────────────────────────┐
│ target-api  (Express :4100)   │◄── GET (per-identity│ backend  (Express :4200, node:sqlite)           │
│  demo "student portal" API,   │    target tokens)   │  /api/agent/v1/runs  ◄── agent bearer token     │
│  serializer.ts is the "dev    │                     │  validate → re-check frozen rules → 1 SQLite tx │
│  change" that leaks a field   │                     │  (run, executions, findings, evidence, events)  │
└───────────────────────────────┘                     │  /api/v1/*  ◄── dashboard session cookie        │
┌───────────────────────────────┐   POST run JSON     │  /api/v1/events (SSE, DB-cursor replay)         │
│ agent  (CLI)                  │ ───────────────────►│  serves the built dashboard (same origin)       │
│  real GETs → frozen engine →  │   (no response      └──────────────▲──────────────────────────────────┘
│  minimal redacted evidence    │    bodies, HMAC                    │ HTTP + SSE
└───────────────────────────────┘    fingerprints only)   ┌──────────┴───────────┐
                                                          │ dashboard (React)    │
                                                          └──────────────────────┘
```

## Packages (npm workspaces)

| Package | Role |
|---|---|
| `engine` | **Frozen** Revision 2.3.5 decision engine (8 files in `engine/frozen`, byte-identical to the original ZIP). Immutable. |
| `contract` | The wire contract shared by agent and backend: strict Zod schemas, `deriveVerdict`, constants (`SUBMIT_PATH`, `MAX_SUBMISSION_BYTES`). |
| `target-api` | Demo API with 4 identities, v1/v2 serializers, a developer-style serializer edit script, and a benchmark server for the 62 frozen executions. |
| `agent` | CLI. Makes real requests, calls the engine, produces minimal evidence, submits to the backend. Makes no authorization decisions of its own. |
| `backend` | Express 5 + `node:sqlite`. Agent registry/auth, contract-validated idempotent ingest, finding derivation, read models, SSE. |
| `dashboard` | React 19 + Vite SPA. Five pages, all data from the API, live via SSE. |
| `e2e` | Integration tests that spawn the real processes. |

## Data flow of one run

1. The agent calls each endpoint with each identity's token (no redirects, timeout, body cap), hands the response to the frozen engine and receives per-property decisions.
2. It emits a `RunSubmission`: facts (status, policy state/presence per property, drift/breach lists, verdict, exit code) plus **evidence = HMAC fingerprint + shape metadata**, never values.
3. `POST /api/agent/v1/runs`: auth → size/content-type → strict schema → idempotency-key → **consistency check (re-derives every decision and the verdict)** → transaction.
4. In the transaction: insert run, executions, derived findings, evidence, then append `run.ingested` + `finding.created` events (sequence = SQLite AUTOINCREMENT). Commit, then wake SSE clients.
5. Each SSE client holds a cursor and reads "events after cursor" from SQLite; a reconnect replays from `Last-Event-ID`. The dashboard uses events only as *"re-read now"* signals and re-fetches REST data, so a missed or dropped event can never leave it wrong.

## Why these design choices

* **Persist before publish, DB as source of truth** – no in-memory queue to lose or grow; replay and live delivery are one code path; restart-safe.
* **Server re-derives verdicts** – a buggy or malicious agent cannot make the backend store an unsupported "CONFIRMED" (or hide a breach behind a PASS that the facts contradict).
* **Shared `deriveVerdict` in the contract** – agent and backend cannot drift apart; it is mutation-tested.
* **Separate credentials and tables** for agents and dashboard sessions.
* **`node:sqlite`** (built into Node ≥ 22.5) – no native build step on demo laptops. It is flagged experimental by Node; the API surface used is tiny (prepare/run/get/all/exec).
* **Dashboard served by the backend** – same origin, no CORS needed, one port to open.

## Backend module map (`packages/backend/src`)

`config` (env schema) · `db` (migrations, tx, reset) · `security` (tokens, hashing, rate limiter, canonical JSON) · `consistency` (re-validation) ·
`findings` (classification table) · `ingest` (idempotent atomic write) · `events` (append/replay/prune) · `sse` (hub) · `queries` (read models) ·
`app` (routes, middleware) · `bootstrap`/`cli-admin` (operator tasks) · `server` (process entry).

## Database (migration 1)

`users`, `sessions` (hash only), `agents` (token hash only), `runs` (unique `run_id`, payload hash), `executions`, `findings` (unique per
execution/class/property; `finding_key` groups recurrences), `evidence`, `events` (AUTOINCREMENT `seq`), `schema_migrations` (checksummed).
