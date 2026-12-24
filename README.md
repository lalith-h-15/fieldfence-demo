# FieldFence

**API response-authorization regression testing for Broken Object Property Level Authorization (BOPLA).**

FieldFence tests APIs under different user roles, evaluates returned JSON fields against a deterministic authorization policy, and identifies explicitly denied fields exposed in API responses.

A central backend and live dashboard distinguish confirmed security findings from unreviewed field changes and operational failures, while minimizing the sensitive evidence stored.

Built for INCEPTRIX 3.0.

**No LLM makes authorization decisions.** The frozen Revision 2.3.5 rule engine evaluates findings, and the backend independently validates submitted decisions.

> FieldFence is a **testing and detection workflow** run against APIs in development, staging, or CI. It does **not** block or proxy live production API traffic.

## Live Demo

- **Live Dashboard:** https://fieldfence-demo-1.onrender.com
- **Explainer Video:** https://youtu.be/eMO6r_JhLwk
- **GitHub Repository:** https://github.com/lalith-h-15/fieldfence-demo
- **Demo Login:** Reviewer credentials are provided in the INCEPTRIX submission PDF.

The live demo uses synthetic student data and runs on Render's free tier. The service may take time to wake up after inactivity, and demo data may reset after a restart.

The explainer video is intended to help judges understand the problem, the security concept, and the FieldFence workflow before exploring the implementation.

## Honest Limitations

See [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) for the full list. Summary:

- **Physical two-computer deployment has not been validated.**
- **The two-host scenario was simulated** using separate processes on a non-loopback network address.
- **Optional 3D topology visualization was not implemented** (the Overview page uses a 2D SVG topology showing real agents and targets only).
- **The complete verified test suite was run on Linux** (Node.js 22.x).
- **Windows testing was attempted but did not fully pass.**
- **No independent external security review has been performed** (the same AI model produced the code, tests, and internal audit).
- **GET JSON responses only** today; no write methods, GraphQL, or automatic BOLA discovery.

## Architecture

FieldFence separates observation from storage so raw API response values and target bearer tokens stay inside the agent by default. Only field paths, policy metadata, endpoint/role identifiers, and keyed HMAC-SHA256 fingerprints are sent to the backend.

```mermaid
flowchart LR
  Target["Target API (GET JSON per role)"] -->|GET| Agent["FieldFence Agent (CLI)"]
  Policy["Policy JSON + Review Overrides"] --> Agent
  Engine["Frozen Rev 2.3.5 Rule Engine"] <--> Agent
  Agent -->|"POST redacted evidence (HMAC-SHA256)"| Backend["Central Backend (Express + SQLite)"]
  Backend -->|"SSE live updates"| Dashboard["Live Dashboard (React SPA)"]
  Reviewer["Human Reviewer"] -->|"Allow / Block / Waive"| Dashboard
  Dashboard -->|"Session-authenticated POST"| Backend
  Backend -.->|"GET policy-overrides (--apply-reviews)"| Agent
```

**No LLM makes any authorization decision.** Every verdict is produced deterministically by the frozen rule engine and re-validated server-side by the backend.

## What You Get

| Piece | What it does |
|---|---|
| `packages/engine` | Frozen Revision 2.3.5 rule engine files + TypeScript adapter. |
| `packages/contract` | Shared strict wire schema and verdict derivation. |
| `packages/target-api` | Demo "student portal" API; a one-line dev change leaks `risk_flag` (breach) or `grade_explanation` (drift). |
| `packages/agent` | CLI: real GET requests → engine → minimal redacted evidence → submit (plus `init` policy drafter). |
| `packages/backend` | Auth, idempotent contract-validated ingest, SQLite (`node:sqlite`), findings, review decisions, and SSE. |
| `packages/dashboard` | React SPA: Overview, Findings, Review queue, Execution history, Agents & targets, Settings & health. |
| `trials/juice-shop` | Reproducible single-run trial against OWASP Juice Shop (honest limits in its README). |
| `.github/` + `ci/` | Composite GitHub Action + workflow that fails a PR on a BLOCKED field; `npm run ci:demo` rehearses it locally. |
| `packages/e2e` | Real-process scenarios 1–6, review loop, `init`, accuracy benchmark, and two-host simulation. |

## Classification

FieldFence keeps security breaches, unreviewed changes, and operational errors strictly separate. See [docs/CLASSIFICATION.md](docs/CLASSIFICATION.md) for the full truth table.

- **CONFIRMED_BOPLA** — An explicitly denied field is present in an API response. This is the only classification treated as a confirmed BOPLA vulnerability.
- **DRIFT** — An unreviewed field appears. It is a review item, **not** automatically a confirmed vulnerability.
- **Operational errors** — 5xx responses, transport failures, timeouts, and related operational problems are **never** described as BOPLA vulnerabilities.

## Requirements

- **Node.js ≥ 22.5** (verified on 22.x; uses built-in `node:sqlite`, which Node.js marks as experimental)
- **npm**
- **No Docker or native builds required** for local execution (`Dockerfile` and `render.yaml` are included only for hosted deployment).

## Quick Start

Run the full demo on one computer (≈2 minutes).

### 1. Install and configure

```bash
npm install
npm run demo:setup
```

Setup creates the local `.env` files, builds the dashboard, and prints the generated dashboard password **once**.

### 2. Start the application

```bash
npm run demo:start
```

Open: `http://127.0.0.1:4200`

Log in using username `admin` and the password printed during setup.

### 3. Run demo scenarios

In a second terminal:

```bash
npm run demo:agent -- clean
```

```bash
npm run demo:agent -- breach
```

```bash
npm run demo:agent -- drift
```

```bash
npm run demo:agent -- fix
```

- `clean` — baseline run, no findings (exit `0`).
- `breach` — adds `risk_flag` to the target → `CONFIRMED_BOPLA`, live on the dashboard (exit `1`).
- `drift` — adds `grade_explanation` → `DRIFT` / review item, not a vulnerability (exit `0` unless `--fail-on-drift`).
- `fix` — reverts the target serializer; agent runs clean again (exit `0`).

### 4. Reset

```bash
npm run demo:reset
```

Restores the clean v1 target serializer and clears runs, executions, findings, evidence, events, and review decisions from the backend database while keeping existing agents and dashboard login users.

## Two Computers

You can run the backend and dashboard on machine B and the target API and agent on machine A. Authentication is never disabled; the agent uses its own revocable token.

See [docs/TWO_COMPUTER.md](docs/TWO_COMPUTER.md) for steps, firewall notes, and the rehearsal checklist, and [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) for common issues.

> **Verification status:** This topology was **simulated** using separate processes on a non-loopback network address. Physical two-computer deployment has **not** been validated.

## Commands and Exit Codes

| Command | Purpose |
|---|---|
| `npm test` | Run every workspace's tests (includes e2e; takes several minutes). |
| `npm run typecheck` | Run `tsc` type checking across all workspaces. |
| `npm run build` | Build the dashboard (Vite) and backend (esbuild bundle). |
| `npm run verify` | Frozen-hash check, secrets scan, typecheck, all tests, build, and e2e (`-- --quick` skips e2e). |
| `npm run mutation -w @fieldfence/backend` | Mutation testing of backend auth, validation, review, and classification logic. |
| `npm run mutation -w @fieldfence/agent` | Mutation testing of agent classification, overrides, and verdict logic. |
| `npm run ci:demo` | Local rehearsal of the CI gate: green (exit `0`) on clean main, red (exit `1`) on blocked field. |
| `npm run demo:*` | Demo setup, start, backend, target, agent scenarios, and reset. |

**Agent exit codes:** `0` success / clean (drift alone exits `0` unless `--fail-on-drift`), `1` finding or check failure, `2` usage/config error, `3` operational error (or `--apply-reviews` fail-closed when overrides cannot be fetched), `4` backend submission failure.

## Environment Configuration (Placeholders Only)

Never commit real `.env` files, passwords, or tokens. Use the provided `.env.example` templates and pass secrets through environment variables:

| Variable | Purpose |
|---|---|
| `TARGET_TOKEN_S101`, `TARGET_TOKEN_FACULTY_A`, `TARGET_TOKEN_FACULTY_B`, `TARGET_TOKEN_ADMIN1` | Per-role bearer tokens sent only by the agent to the target API. |
| `FIELDFENCE_AGENT_TOKEN` | Separate bearer token used by the agent to authenticate to the backend. |
| `FIELDFENCE_EVIDENCE_KEY` | Optional ≥ 32-char secret for keyed `HMAC-SHA256` fingerprints (ephemeral 32-byte key used if unset). |
| `FIELDFENCE_ADMIN_PASSWORD` | Bootstrap dashboard admin password (≥ 12 chars, non-weak). |
| `FIELDFENCE_REVIEWER_PASSWORD` | Required in hosted demo mode for the limited `reviewer` account. |

## GitHub Actions Integration

Use the composite action in `.github/actions/fieldfence` and pass a unique `run-label` from your calling workflow:

```yaml
- name: FieldFence authorization check
  uses: ./.github/actions/fieldfence
  with:
    config: ci/agent.config.json
    policy-overrides: ci/fieldfence.overrides.json
    run-label: gh-${{ github.run_id }}
```

By default, `fail-on-drift` is `'false'` (only confirmed breaches fail with exit `1`). Set `fail-on-drift: 'true'` to also fail on unreviewed `DRIFT` fields.

## Documentation

- [ARCHITECTURE](docs/ARCHITECTURE.md) — system design, trust boundaries, and data flow
- [API](docs/API.md) — backend agent and dashboard routes
- [SECURITY](docs/SECURITY.md) — auth, redaction, keyed HMAC-SHA256 fingerprints, and scope limits
- [CLASSIFICATION](docs/CLASSIFICATION.md) — property and verdict truth table
- [REVIEW_WORKFLOW](docs/REVIEW_WORKFLOW.md) — Allow / Block / Waive queue and append-only history
- [CI_GATE](docs/CI_GATE.md) — GitHub Action, workflow YAML, and local rehearsal
- [INIT](docs/INIT.md) — `fieldfence-agent init` policy drafting aid
- [ACCURACY](docs/ACCURACY.md) — self-authored regression benchmark and limits
- [PITCH_DEMO](docs/PITCH_DEMO.md) — live presentation demo walkthrough
- [TWO_COMPUTER](docs/TWO_COMPUTER.md) — split-host setup and checklist
- [TROUBLESHOOTING](docs/TROUBLESHOOTING.md) — common setup and runtime issues
- [KNOWN_LIMITATIONS](docs/KNOWN_LIMITATIONS.md) — verified gaps and unverified environments

## Layout

```text
packages/
  engine/       Frozen Revision 2.3.5 engine + adapter
  contract/     Shared strict wire schema and verdict derivation
  target-api/   Synthetic Student Portal demo API + portal page
  agent/        CLI runner, init drafter, evidence redaction, submission
  backend/      Express API, SQLite migrations, review queue, SSE
  dashboard/    React + Vite live dashboard SPA
  e2e/          End-to-end scenarios, review loop, benchmark, two-host sim
scripts/        demo.mjs, verify.mjs, ci-demo.mjs, hosted-server.ts
demo/           agent.config.json, policy.json, agent.env.example
ci/             CI agent config and exported overrides example
trials/         juice-shop trial artifacts and README
docs/           Architecture, security, classification, and workflow docs
.github/        Composite GitHub Action and workflow YAML
Dockerfile      Single-service container build for hosted demo
render.yaml     Render free-tier deployment blueprint
```
