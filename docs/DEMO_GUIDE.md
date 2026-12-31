# Demo Guide

This guide walks through presenting or testing FieldFence Revision 8 locally and in the browser.

## Option 1 — Interactive Public Demo (`/demo`)

No login or cookies are required. Start the backend + built dashboard:

```bash
npm ci
npm run build
FIELDFENCE_STATIC_DIR=packages/dashboard/dist node packages/backend/dist/server.cjs
```

Open `http://127.0.0.1:4200/demo` and click **START INTERACTIVE DEMO**.

### The 7 Stages

| # | Stage | Real or Simulated | What Happens |
|---:|---|---|---|
| 1 | Clean baseline | Real | Agent runs 13 GET requests as `s101`, `faculty_a`, and `admin1` against a private per-run loopback API. Exit `0`, 13/13 `PASS`. |
| 2 | A developer adds one line | Simulated code change / real HTTP probe | Serializer swaps in `out.risk_flag = s.risk_flag`. A real `GET /api/students/101` shows `risk_flag` in the JSON diff. |
| 3 | FieldFence checks the new response | Real | Agent re-runs all 13 checks against the same policy. `s101` receives `risk_flag` → `CONFIRMED_BOPLA` (exit `1`). |
| 4 | Confirmed BOPLA | Real | Backend re-verifies with `checkSubmission()` and records the finding in the run's in-memory SQLite DB with HMAC-SHA256 evidence only. |
| 5 | The CI gate fails | Simulated pipeline / real exit code | Displays a local pipeline rehearsal stopping on the agent's real exit code `1`. No external CI ran. |
| 6 | The field is removed | Simulated code change / real HTTP probe | Serializer reverts. A real probe confirms `risk_flag` is gone. |
| 7 | Re-check and green gate | Real | Agent runs a third time. 13/13 `PASS`, exit `0`, finding transitions to resolved. |

### Interactive Controls

- **Pause / Resume / Step / Replay** control execution stage by stage.
- **Live Security Topology**: click or press `Enter`/`Space` on any of the six components; use arrow keys (`ArrowRight`/`ArrowDown`/`ArrowLeft`/`ArrowUp`/`Home`/`End`) to move focus between nodes.
- **Mobile Flow List**: default view on narrow screens (`<= 720px`) with textual status labels so status never relies on colour alone.
- **Security Analytics**: request counts, verdicts per scan, severity counts, event timeline, and before/after comparison — computed strictly from the run's payloads.

> Note: Resetting while a stage is actively executing returns `409 DEMO_BUSY`. Wait for the current stage to finish, then click **Replay** or reset.

## Option 2 — Local Two-Terminal CLI Walkthrough

```bash
npm run demo:setup
npm run demo:start
```

In a second terminal:

```bash
npm run demo:agent -- clean
npm run demo:agent -- breach
npm run demo:agent -- drift
npm run demo:agent -- fix
npm run demo:reset
```

Open `http://127.0.0.1:4200/console/` with username `admin` and the password printed once by `npm run demo:setup`.

## Option 3 — Local CI Gate Rehearsal

```bash
npm run ci:demo
```

Runs a fast local rehearsal demonstrating a green pass on clean code and a failing exit code `1` when a blocked field is returned.
