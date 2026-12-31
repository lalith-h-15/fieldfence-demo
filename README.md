# FieldFence

**Deterministic response-authorization (BOPLA) regression testing for REST APIs.**

FieldFence calls your API as different authenticated roles, evaluates every returned JSON property against a role-aware policy using a **frozen deterministic rule engine (Revision 2.3.5)**, and reports confirmed breaches, unreviewed drift, and operational errors — **without ever storing sensitive response values**.

No LLM makes any authorization decision. The engine is a fixed rule matrix, and the backend independently re-checks every decision an agent claims against the frozen rules before persisting anything.

## The problem: OWASP API3:2023 (BOPLA)

**Broken Object Property Level Authorization (BOPLA)** happens when an API returns object properties that the requesting role is not permitted to see — for example, a one-line serializer change (`out.risk_flag = s.risk_flag`) that leaves unit tests green and the UI unchanged, while silently leaking an internal field in JSON responses.

FieldFence separates three distinct outcomes so real vulnerabilities are never buried under noise:

| Classification | Meaning | Default exit code |
|---|---|---:|
| **`CONFIRMED_BOPLA`** | An explicitly denied property was returned in an eligible 2xx JSON response | `1` (blocks CI) |
| **`DRIFT` / `REVIEW`** | An unreviewed property appeared; queued for human review (never labelled a vulnerability) | `0` (`1` with `--fail-on-drift`) |
| **`OPERATIONAL_ERROR`** | Network failure, timeout, 5xx, invalid JSON, or auth failure (never treated as clean or BOPLA) | `3` |

## What FieldFence does — and does not — cover

**In scope:**
- Response-side property-level exposure detection (**BOPLA**) on `GET` endpoints returning JSON, using explicit role-based allow/deny policies.
- Status/BFLA and BOLA assertions encoded in the frozen Revision 2.3.5 contract where configured.
- Redacted, HMAC-SHA256-fingerprinted evidence (no response bodies or raw leaked values stored).
- Human review workflow (`ALLOW` / `BLOCK` / `WAIVE`) for unreviewed drift, with append-only history.
- Isolated, no-login public interactive demo (`/demo`) with live security topology and analytics computed directly from each run's real HTTP/agent payloads.

**Out of scope:**
- Not a complete API security platform, WAF, or runtime proxy.
- Does not cover write-side authorization (`POST`/`PUT`/`PATCH`/`DELETE` mass assignment), GraphQL, gRPC, WebSockets, or unauthenticated endpoint discovery.
- Does not discover authorization flaws not represented in the configured policy/manifest.

See [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) and [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Architecture

```mermaid
flowchart LR
  ID["Identities\n(per-role tokens)"] -->|credentials| AG["FieldFence Agent\n(@fieldfence/agent)"]
  AG -->|HTTP GET| API["Target API\n(under test)"]
  API -->|JSON response| AG
  AG -->|evaluate| ENG["Frozen Engine\n(Rev 2.3.5)"]
  ENG -->|property decisions\n+ redacted evidence| AG
  AG -->|POST RunSubmission\n(bearer token)| BE["Central Backend\n(@fieldfence/backend\nExpress + node:sqlite)"]
  BE -->|re-check frozen rules\natomic ingest + SSE| DB[("SQLite")]
  BE -->|REST + SSE| UI["Dashboard (/console/)\n& Public Demo (/demo)"]
  AG -.->|exit code 0 / 1 / 3| CI["CI Gate\n(GitHub Actions)"]
```

In the built-in public demo (`/demo`), every visitor run spins up its own isolated loopback `@fieldfence/target-api`, an in-memory SQLite database, random target tokens, and a unique **32-byte ephemeral evidence key** (`ephemeral: true`, `preview: false`) that is zeroed and cleared on destroy/reset. The pull request edit and CI pipeline graph inside `/demo` are **simulated and explicitly labelled**; the HTTP requests, agent execution, policy evaluation, backend consistency check, finding lifecycle, and exit codes are **real**.

## Technology stack

- **Runtime:** Node.js `>=22.5` (tested on Node 22 and Node 24; uses built-in `node:sqlite`)
- **Language:** TypeScript (strict mode across all workspaces)
- **Backend:** Express 5, `node:sqlite`, Zod, `bcryptjs`, Server-Sent Events (SSE)
- **Frontend:** React 19, Vite, Vitest + Testing Library
- **Engine:** Frozen JavaScript rule matrix (Revision 2.3.5, SHA-256 verified)
- **Packaging:** npm workspaces, pinned `package-lock.json`, esbuild backend bundle, Docker (`node:22-slim`)

## Key capabilities

- **Deterministic verification:** Backend re-derives every claimed property decision and verdict before ingest.
- **Minimal redacted evidence:** Strict Zod schema rejects unexpected fields (no response body can be smuggled); evidence stores shape metadata and keyed HMAC-SHA256 fingerprints only.
- **Ephemeral per-run demo keys (Revision 8):** Public demo runs generate unique 32-byte random keys via `@fieldfence/agent`'s `resolveEvidenceKey`, reused across all scans in the run, zeroed and cleared on destruction, and never exposed in responses or logs.
- **Lifecycle race safety (Revision 8):** Resetting a demo run during active stage execution returns `409 DEMO_BUSY` instead of corrupting state; mid-flight destruction guards prevent post-destroy commits or stale failure logging.
- **Live security topology & analytics (`/demo`):** Six-component topology driven by server-emitted `actor`/`edge` events, keyboard navigation (Enter/Space/arrow keys/`Home`/`End`), accessible edge labels, reduced-motion support, and mobile flow-list view.
- **CI integration:** Local rehearsal (`npm run ci:demo`) plus reusable GitHub Action (`.github/actions/fieldfence`).

## Quick start (local, ≈2 minutes)

```bash
npm ci
npm run demo:setup        # creates local .env files, builds dashboard, prints admin password once
npm run demo:start        # backend on :4200 + demo target API on :4100
```

Open:
- Public landing page: `http://127.0.0.1:4200/`
- Public interactive demo (no login): `http://127.0.0.1:4200/demo`
- Admin console (login required): `http://127.0.0.1:4200/console/`

In a second terminal, run the real CLI scenarios against the target API:

```bash
npm run demo:agent -- clean    # clean run (exit 0)
npm run demo:agent -- breach   # leaks risk_flag -> CONFIRMED_BOPLA (exit 1)
npm run demo:agent -- drift    # adds grade_explanation -> DRIFT / review (exit 0)
npm run demo:agent -- fix      # reverts target -> clean again (exit 0)
npm run demo:reset             # restores target & clears backend data (keeps agents + users)
```

## Environment configuration

See [packages/backend/.env.example](packages/backend/.env.example) for every setting, documented inline. Key variables:

| Variable | Default | Purpose |
|---|---|---|
| `FIELDFENCE_PORT` | `4200` | Backend listen port (Dockerfile maps Render's `PORT` automatically) |
| `FIELDFENCE_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker/containers) |
| `FIELDFENCE_DB_PATH` | `./data/fieldfence.db` | SQLite database file path |
| `FIELDFENCE_STATIC_DIR` | unset | Path to built dashboard (`packages/dashboard/dist`) |
| `FIELDFENCE_ALLOWED_ORIGINS` | `""` | Comma-separated allowed CORS origins (never `*`) |
| `FIELDFENCE_ADMIN_USERNAME` | `admin` | Initial admin username |
| `FIELDFENCE_ADMIN_PASSWORD` | unset | Bootstrap admin password (`>=12` chars, rejects weak passwords) |
| `FIELDFENCE_TRUST_PROXY` | `false` | Enable behind TLS reverse proxy (Render/Nginx) |
| `FIELDFENCE_COOKIE_SECURE` | `auto` | Session cookie `Secure` flag (`auto` / `true` / `false`) |
| `FIELDFENCE_PUBLIC_DEMO` | `true` | Enables/disables `/api/public/v1/*` and `/demo` |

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

Agent exit codes: `0` pass (or drift without `--fail-on-drift`), `1` finding/check failure, `2` usage/config error, `3` operational error, `4` submission failure.

## Docker

```bash
docker build -t fieldfence-demo .
docker run --rm -p 10000:10000 \
  -e PORT=10000 \
  -e FIELDFENCE_ADMIN_PASSWORD="replace-with-a-strong-random-password" \
  fieldfence-demo
```

The container builds both `@fieldfence/dashboard` and `@fieldfence/backend`, binds to `0.0.0.0:${PORT:-10000}`, exposes `/healthz`, and serves the public site (`/`), interactive demo (`/demo`), and admin console (`/console/`) from one process.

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
