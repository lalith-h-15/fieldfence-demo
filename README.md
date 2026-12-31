# FieldFence

**Deterministic response-authorization (BOPLA) regression testing for REST APIs — built for INCEPTRIX 3.0.**

- **Live Demo:** https://fieldfence-demo-1.onrender.com (interactive demo at `/demo`, admin console at `/console/`)
- **Explainer Video:** https://youtu.be/eMO6r_JhLwk
- **GitHub Repository:** https://github.com/lalith-h-15/fieldfence-demo

Ordinary endpoint-level authorization only checks whether a role may call a route (`200` vs. `403`). It misses **OWASP API3:2023 — Broken Object Property Level Authorization (BOPLA)**, where an authorized `200 OK` response quietly includes a property that role should never see — for example, a one-line serializer change (`out.risk_flag = s.risk_flag`) that leaves existing tests green and the UI unchanged.

FieldFence calls your API as different authenticated roles, evaluates every returned JSON property against a role-aware policy using a **frozen deterministic rule engine (Revision 2.3.5)**, and reports confirmed breaches, unreviewed drift, and operational errors — **without ever storing sensitive response values**. No LLM makes any authorization decision, and the backend independently re-checks every claimed decision against the frozen rules before persisting anything.

## Public Demo vs. Authenticated Console

| Surface | Route | Authentication | Storage & Security Boundary |
|---|---|---|---|
| **Public Interactive Demo** | `/demo` (landing at `/`) | None (no login, no cookies) | Separate router mounted before `/api/v1`; per-run loopback `@fieldfence/target-api`, `:memory:` SQLite DB, random tokens, and unique 32-byte ephemeral evidence key. CSRF header + Origin check + rate limits on POST. |
| **Admin Console** | `/console/` | Required (`HttpOnly`, `SameSite=Strict` session cookie + CSRF header + Origin check) | Persistent SQLite DB, `bcryptjs`-hashed passwords, hashed agent bearer tokens, findings, execution history, and append-only human review queue. |

## Classification outcomes

| Outcome | Meaning | Default exit code |
|---|---|---:|
| **`CONFIRMED_BOPLA`** | An explicitly denied property was returned in an eligible 2xx JSON response | `1` (blocks CI) |
| **`DRIFT` / `REVIEW`** | An unreviewed property appeared; queued for human review (never labelled a vulnerability) | `0` (`1` with `--fail-on-drift`) |
| **`OPERATIONAL_ERROR`** | Network failure, timeout, 5xx, invalid JSON, or auth failure (never treated as clean or BOPLA) | `3` |

## Presenter-controlled 7-stage demo (`/demo`)

The interactive demo advances strictly on presenter clicks — **no autoplay timers or automatic stage progression**.

- **Start (`START INTERACTIVE DEMO`):** Creates an isolated run and executes **Stage 1 only**, then pauses indefinitely.
- **Next Step (`Next Step ▸`):** Executes **exactly one** subsequent backend stage and pauses again. Duplicate clicks while executing are blocked, and stale responses after reset are ignored.
- **Back (`◂ Back`):** Revisits already-completed stages locally without re-executing backend stages or changing server state.
- **Reset (`↺ Reset`):** Destroys the active run on the backend and returns to the initial screen (while a stage is actively executing, the backend rejects resets with `409 DEMO_BUSY`).
- **Topology animations:** Packet animations run **only while a stage is actively executing** and stop immediately when it finishes, leaving the resulting node/edge tones and status visible.

| # | Stage | Execution |
|---:|---|---|
| 1 | Clean baseline | Real |
| 2 | A developer adds one line | Contains a simulated step (real HTTP probe) |
| 3 | FieldFence checks the new response | Real |
| 4 | Confirmed BOPLA | Real |
| 5 | The CI gate fails | Contains a simulated step (real exit code) |
| 6 | The field is removed | Contains a simulated step (real HTTP probe) |
| 7 | Re-check and green gate | Real |

Full walkthrough: [docs/DEMO_GUIDE.md](docs/DEMO_GUIDE.md) and [docs/PUBLIC_DEMO.md](docs/PUBLIC_DEMO.md).

## Architecture

```mermaid
flowchart LR
  ID["Identities<br/>(per-role tokens)"] -->|"credentials"| AG["FieldFence Agent<br/>(@fieldfence/agent)"]
  AG -->|"HTTP GET"| API["Target API<br/>(under test)"]
  API -->|"JSON response"| AG
  AG -->|"evaluate"| ENG["Frozen Engine<br/>(Rev 2.3.5)"]
  ENG -->|"property decisions<br/>+ redacted evidence"| AG
  AG -->|"POST RunSubmission<br/>(bearer token)"| BE["Central Backend<br/>(@fieldfence/backend<br/>Express + node:sqlite)"]
  BE -->|"re-check frozen rules<br/>atomic ingest + SSE"| DB[("SQLite")]
  BE -->|"REST + SSE"| UI["Console (/console/)<br/>& Public Demo (/demo)"]
  AG -.->|"exit code 0 / 1 / 3"| CI["CI Gate<br/>(GitHub Actions)"]
```

## Security model

- **BOPLA detection & policy enforcement:** Evaluates eligible 2xx JSON responses against per-role allow/deny rules using the immutable, SHA-256-verified Revision 2.3.5 engine.
- **Evidence generation & backend re-verification:** The wire contract uses strict Zod schemas that reject unexpected fields (no response body can be smuggled). Only shape metadata and keyed **HMAC-SHA256** fingerprints leave the agent; the backend runs `checkSubmission()` to re-derive every observation decision and verdict before ingest.
- **Drift & human review workflow:** Unreviewed properties are classified as `DRIFT` (never false-alarmed as confirmed vulnerabilities) and queued in `/console/` for explicit `ALLOW` / `BLOCK` / `WAIVE` decisions with append-only history.
- **CI enforcement:** Agent exits `1` on confirmed breaches (and on drift when `--fail-on-drift` is set). The reusable GitHub Action lives at `.github/actions/fieldfence`.
- **Real vs. simulated in `/demo`:** The HTTP server, requests, agent execution, policy evaluation, backend consistency check, finding resolution, and exit code are **real**. Only the pull request serializer swap and the CI pipeline graph displayed in `/demo` are **simulated and explicitly labelled**.

## Revision 8 engineering highlights

- **Per-run 32-byte ephemeral evidence keys:** Replaced the fixed demo signing key with a unique random key per `DemoRun` (`ephemeral: true`, `preview: false`), so runs cannot correlate or share signing material across visitors.
- **Key isolation & lifecycle cleanup:** Reused across all scans within one run for fingerprint verification, then zeroed (`key.fill(0)`) and nulled on destroy/reset so keys do not linger in memory or leak into responses/logs.
- **Race-safe lifecycle & reset protection:** Resetting a run during an active stage returns `409 DEMO_BUSY` instead of tearing down resources mid-flight, and `assertAlive()` guards prevent destroyed runs from committing stages or logging stale failures.
- **Presenter-controlled stage progression:** Replaced timed autoplay with explicit `Start` / `Next Step` / `Back` / `Reset` controls and duplicate-click/stale-response guards so judges and reviewers can inspect every stage at their own pace.
- **Accessibility & responsive improvements:** Added arrow-key/`Home`/`End` navigation between topology nodes, `role="img"` ARIA labels on edges, JS-level `prefers-reduced-motion` packet gating, improved timestamp contrast, and mobile flow-list status labels.
- **GitHub CI integration:** Added `.github/workflows/ci.yml` (least-privilege `npm ci` + `npm run verify`) and fixed the default `run-label` in `.github/actions/fieldfence/action.yml` to comply with the CLI's strict validation regex.

## Technology stack

- **Runtime:** Node.js `>=22.5` (tested on Node 22 and Node 24; uses built-in `node:sqlite`)
- **Language:** TypeScript (strict mode across all workspaces)
- **Backend:** Express 5, `node:sqlite`, Zod, `bcryptjs`, Server-Sent Events (SSE)
- **Frontend:** React 19, Vite, Vitest + Testing Library
- **Engine:** Frozen JavaScript rule matrix (Revision 2.3.5, SHA-256 verified)
- **Packaging:** npm workspaces, pinned `package-lock.json`, esbuild backend bundle, Docker (`node:22-slim`)

## Quick start (local, ≈2 minutes)

```bash
npm ci
npm run demo:setup        # creates local .env files, builds dashboard, prints admin password once
npm run demo:start        # backend on :4200 + demo target API on :4100
```

Open `http://127.0.0.1:4200/` (landing), `/demo` (no-login interactive demo), or `/console/` (authenticated admin console).

In a second terminal, run the real CLI scenarios against the target API:

```bash
npm run demo:agent -- clean    # clean run (exit 0)
npm run demo:agent -- breach   # leaks risk_flag -> CONFIRMED_BOPLA (exit 1)
npm run demo:agent -- drift    # adds grade_explanation -> DRIFT / review (exit 0)
npm run demo:agent -- fix      # reverts target -> clean again (exit 0)
npm run demo:reset             # restores target & clears backend data (keeps agents + users)
```

## Environment configuration

See [packages/backend/.env.example](packages/backend/.env.example) for every setting. Key variables:

| Variable | Default | Purpose |
|---|---|---|
| `FIELDFENCE_PORT` | `4200` | Backend listen port (`Dockerfile` maps Render's `PORT` automatically) |
| `FIELDFENCE_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker/containers) |
| `FIELDFENCE_DB_PATH` | `./data/fieldfence.db` | SQLite database file path |
| `FIELDFENCE_STATIC_DIR` | unset | Path to built dashboard (`packages/dashboard/dist`) |
| `FIELDFENCE_ALLOWED_ORIGINS` | `""` | Comma-separated allowed CORS origins (never `*`) |
| `FIELDFENCE_ADMIN_USERNAME` | `admin` | Initial admin username |
| `FIELDFENCE_ADMIN_PASSWORD` | unset | Bootstrap admin password (`>=12` chars, rejects weak passwords) |
| `FIELDFENCE_TRUST_PROXY` | `false` | Enable behind TLS reverse proxy (Render/Nginx) |
| `FIELDFENCE_COOKIE_SECURE` | `auto` | Session cookie `Secure` flag (`auto` / `true` / `false`) |
| `FIELDFENCE_PUBLIC_DEMO` | `true` | Enables/disables `/api/public/v1/*` and `/demo` |

## Docker

```bash
docker build -t fieldfence-demo .
docker run --rm -p 10000:10000 \
  -e PORT=10000 \
  -e FIELDFENCE_ADMIN_PASSWORD="replace-with-a-strong-random-password" \
  fieldfence-demo
```

The `Dockerfile` builds `@fieldfence/dashboard` and `@fieldfence/backend`, runs `node packages/backend/dist/server.cjs`, binds to `0.0.0.0:${PORT:-10000}`, exposes `/healthz`, and serves `/`, `/demo`, and `/console/` from one process.

> Note: Docker build commands are derived from `Dockerfile`; Docker CLI is not installed in the Windows verification environment used for the latest documentation pass.

## Testing and verification

```bash
npm run verify                 # frozen-engine SHA-256 check, secrets scan, lockfile check, typecheck, unit tests, build, e2e
npm run verify -- --quick      # same, skipping e2e
npm run check:lock             # verifies pinned integrity hashes and registry.npmjs.org origin
npm run check:package          # ensures no DB, .env, node_modules, dist, or coverage artifacts
npm run ci:demo                # local rehearsal of the CI gate
npm run mutation -w @fieldfence/backend
npm run mutation -w @fieldfence/agent
```

Latest verified local `npm run verify` results (exit code `0`):
- **Frozen engine `SHA256SUMS`:** PASS · **Secrets scan:** PASS · **`check:lock`:** PASS (257 packages)
- **Typecheck (all 7 workspaces) & production build:** PASS
- **Tests:** engine `62/0/0`, contract `8/0/0`, target-api `27/0/0`, agent `78/0/0`, backend `120/0/1` (`SEC-04` POSIX mode `600` skipped on Windows), dashboard `48/0/0`, e2e `22/0/0` (pass/fail/skipped).

Agent exit codes: `0` pass (or drift without `--fail-on-drift`), `1` finding/check failure, `2` usage/config error, `3` operational error, `4` submission failure.

## Honest limitations

- **No independent external security audit** or security certification.
- **Not a complete API security platform:** no write-side (`POST`/`PUT`/`PATCH`/`DELETE`) mass-assignment testing, GraphQL, gRPC, WebSockets, or unauthenticated endpoint discovery.
- **Limited scope:** BOLA/BFLA checks apply only where explicitly encoded in the configured policy/manifest.
- **Simulated demo steps:** the pull request edit and CI pipeline graph inside `/demo` are simulated and labelled.
- **Deployment & persistence:** public demo runs live in server memory (max 4 concurrent runs, 10 min idle / 30 min max-age expiry) and end on backend restart; SQLite files are not encrypted at rest; rate limiting is in-memory per process.
- **Two-computer run:** simulated locally with separate processes on a non-loopback address, not yet tested across two physical computers.

See [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) and [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Project structure

```text
packages/
  engine/       Frozen Revision 2.3.5 rule engine (8 SHA-256-verified files) + adapter
  contract/     Strict Zod wire contract + shared verdict derivation
  target-api/   Synthetic student portal API with clean (v1) and regressed (v2) serializers
  agent/        CLI evaluator: HTTP GET -> engine -> redacted HMAC evidence -> submit
  backend/      Express 5 + node:sqlite backend, consistency check, SSE, public demo engine
  dashboard/    React 19 + Vite SPA (public site + /demo topology/analytics + /console/)
  e2e/          Real-process end-to-end tests (scenarios 1-6, two-host sim, public demo)
ci/             Demo CI config and policy overrides
demo/           Local demo policy and agent config
docs/           Architecture, security, threat model, demo guide, limitations
scripts/        Verification, lockfile, package, demo, and CI rehearsal scripts
```

## Documentation

- [ARCHITECTURE.md](docs/ARCHITECTURE.md) · [THREAT_MODEL.md](docs/THREAT_MODEL.md) · [SECURITY.md](docs/SECURITY.md)
- [DEMO_GUIDE.md](docs/DEMO_GUIDE.md) · [PUBLIC_DEMO.md](docs/PUBLIC_DEMO.md) · [DEVELOPMENT.md](docs/DEVELOPMENT.md)
- [CLASSIFICATION.md](docs/CLASSIFICATION.md) · [REVIEW_WORKFLOW.md](docs/REVIEW_WORKFLOW.md) · [CI_GATE.md](docs/CI_GATE.md)
- [API.md](docs/API.md) · [ACCURACY.md](docs/ACCURACY.md) · [COMPARISON.md](docs/COMPARISON.md)
- [KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) · [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) · [TWO_COMPUTER.md](docs/TWO_COMPUTER.md)
- [REVISION_8_REPORT.md](REVISION_8_REPORT.md)

## Contributing & security

- Contributions: see [CONTRIBUTING.md](CONTRIBUTING.md).
- Vulnerability reports: see [SECURITY.md](SECURITY.md).
- License: [LICENSE](LICENSE).
