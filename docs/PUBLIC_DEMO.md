# Public experience and interactive demo (Revision 6)

## What visitors get
* `/` — landing page: the problem, how FieldFence works, a plain statement of what is real and what is simulated.
* `/demo` — **START INTERACTIVE DEMO**: a seven-stage scenario executed live, one stage per server call:
  1 clean baseline → 2 a developer adds `out.risk_flag = s.risk_flag` → 3 policy evaluation → 4 confirmed BOPLA finding → 5 CI gate fails → 6 fix → 7 re-evaluation, green gate.
* Pause, resume, step, replay; request/response viewer with per-field policy badges; code and before/after JSON diff; findings panel; BOPLA explainer; CI pipeline; activity log; glossary tooltips.
* No login, no cookies. The team dashboard moved to **`/console/`** and keeps its login unchanged.

## Live security topology and analytics (Revision 7)
* **LIVE SECURITY TOPOLOGY** shows only components that exist in the demo: user identities, FieldFence agent, Student API (the per-run target), policy engine (frozen engine, runs inside the agent), backend ingestion, CI gate (simulated). Seven flows: credential, GET request, JSON response, response-vs-policy, verdict, submit result, exit code.
* State is derived from the run's real stage payloads (`site/topology.ts`) and from the `actor`/`edge` fields the backend attaches to every event (`DemoEvent`). Cyan = normal, amber = property absent from the baseline (stage 2), red = confirmed violation (from the real `CONFIRMED_BOPLA` count / finding), green = remediated and re-verified. Packets animate only along edges the focused stage marks active; there is no free-running timer, and reduced-motion hides them.
* Click or press Enter on a node for responsibility, state, API/policy info, events from that component and findings. On a confirmed BOPLA the exact response path (API → agent → policy → backend) and the policy reason are highlighted.
* Mobile: a vertical **Flow list** (accessible alternative, default on small screens) and a diagram with zoom buttons and native pan/scroll.
* **Security analytics** (`site/analytics.ts`): request counts, PASS/DRIFT/CONFIRMED per scan, finding severity, active findings and events over time, before/after/fix comparison. Every number is computed from the run payloads; before a stage runs its figures are absent. The topology does not represent real network traffic.

## What is real / simulated
| Real (executed per run) | Simulated (labelled in the UI) |
|---|---|
| A private target API (`@fieldfence/target-api`) on a random loopback port with random tokens | The pull request / the one-line code change (a serializer pointer is swapped; the response it produces is real) |
| The real agent (`runAll`), real HTTP GETs, frozen engine, `demo/policy.json`, 13 endpoints | The CI pipeline graph (checkout/install/build/merge nodes) |
| The backend's real `checkSubmission` + `ingestRun` into a **per-run in-memory SQLite DB** | |
| Findings, resolution, and the gate exit code (0/1) from the agent's real result | |

Nothing is hard-coded: verdicts come from the engine. The backend test swaps the regression for a no-op (→ exit 0) and for an `admin_notes` leak (→ CONFIRMED on `admin_notes`). **This is not GitHub Actions**; no external CI ran.

## Security model
* Public API `/api/public/v1/*` is a separate router mounted before `/api/v1`: no cookies, no session, read-only with respect to production data. The demo writes only to its own in-memory DB.
* Admin (`/api/v1/*`, session + CSRF + Origin) and agent (`/api/agent/v1/*`, bearer) APIs are untouched; tests assert they still return 401 without credentials.
* POST needs `x-fieldfence-csrf: 1` and an allowed Origin; run ids match `^dm_[0-9a-f]{16}$`; JSON body limit 1 kB.
* Limits: 8 starts/min/IP, 120 advances/min/IP, max 4 concurrent runs (else 503 `DEMO_BUSY`), idle TTL 10 min, max age 30 min. One advance at a time per run (a simultaneous second gets 409).
* Responses contain no run tokens, agent tokens, hashes, env values or paths (asserted).
* `FIELDFENCE_PUBLIC_DEMO=false` turns the public API off (404 `DEMO_DISABLED`).

## Deployment (not performed by this revision)
1. `npm ci && npm run build`.
2. Run `node packages/backend/dist/server.cjs` **from the repository with `node_modules` present** (the agent resolves `@fieldfence/engine/package.json` at runtime to fingerprint the engine).
3. Env: `FIELDFENCE_STATIC_DIR=packages/dashboard/dist`, `FIELDFENCE_ALLOWED_ORIGINS=https://your.host`, `FIELDFENCE_ADMIN_PASSWORD` (≥12 chars), `FIELDFENCE_DB_PATH`, `FIELDFENCE_PUBLIC_DEMO` (default true).
4. Behind a reverse proxy set `FIELDFENCE_TRUST_PROXY` correctly, otherwise all visitors share one IP for rate limiting.
5. Serve over HTTPS. The existing deployment was not touched.

## Known limitations
* Demo runs live in server memory: a backend restart ends active runs (the UI shows "session expired" and offers Replay).
* Capacity is 4 concurrent visitors; a fifth sees a "busy, try again" message. This is deliberate (each run starts a server and a database).
* Auto-advance pacing (~2.8 s/stage) is driven by the browser; pause only stops the browser calling `advance`.
* The system font stack is used (CSP forbids external fonts), so typography varies by OS.
* Browser checks were headless Chrome at 1366 px and 390 px only; no real phones, other browsers, or screen readers. Accessibility was designed for (landmarks, focus styles, `role=log`, reduced-motion, contrast) but not audited with assistive technology.
* The topology is a fixed six-component layout: it explains this demo, not arbitrary systems. Touch pinch-zoom depends on the browser; the +/- buttons are the reliable zoom.
* Dashboard Vitest tests for the site use mocked or hand-written fixture input; real behaviour is covered by backend and e2e tests.
* Nothing has been deployed, pushed, or validated on an external host or GitHub Actions.
