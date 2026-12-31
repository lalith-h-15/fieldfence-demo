# Revision 7 — Live security topology and analytics

Base: Revision 6 (`fieldfence-revision-6.zip`, preserved). Engine Revision 2.3.5 untouched; frozen-file check passes. No new dependencies. Nothing deployed or pushed.

## Delivered
* **LIVE SECURITY TOPOLOGY** inside `/demo`: six real components, seven real flows, directional edges with packets only on active edges, tone colours (cyan/amber/red/green; purple for policy), clickable and keyboard-operable nodes with a detail panel (responsibility, state, API/policy info, events, findings, BOPLA response path and reason).
* **Event → node mapping from the server**: every demo event now carries `actor` (node) and optional `edge`, so the UI does not guess (`packages/backend/src/demo/engine.ts`).
* **Security analytics**: request counts, verdict breakdown per scan, finding severity, active-findings/events timeline, before/after/fix comparison; all computed in `analytics.ts` from the run payloads.
* **Responsive**: desktop diagram plus detail panel; mobile defaults to a vertical flow list, diagram has zoom and pan.
* The earlier simple flow diagram was replaced by the topology.

## Verification (executed this revision)
| Check | Result |
|---|---|
| `npm run verify` | exit 0, all steps PASS |
| Tests pass/fail/skip | engine 62/0/0, contract 8/0/0, target-api 27/0/0, agent 77/0/0, backend 117/0/0 (+1), e2e 22/0/0 (+2), dashboard 46/0 (+7) |
| Mutation | backend 52/52; agent 42/42 (2 equivalent) |
| `ci:demo`, `check:lock` | exit 0; lock ok (257 packages) |
| Topology across the full real lifecycle (e2e, real HTTP, real agent) | each of the 7 stages asserted for node/edge tone and activity, incl. failure → remediation transition and replay identity |
| Event→node mapping | backend test (actor/edge valid, per-stage attribution) and e2e (CI node events only from the gate stage) |
| Analytics vs run data | e2e: totals 41 requests (3×13 + 2 probes), verdict counts per scan, severity, comparison, partial-run figures absent; two interleaved concurrent runs give identical, independent figures; reset + replay reproduces them |
| Headless Chrome 1366 px / 390 px, built server | all 7 stages stepped; node/edge tones read from the DOM per stage; 0 console errors; no horizontal page scroll; screenshots reviewed |

## Not verified / limitations
Real phones, Safari/Firefox, screen readers; touch pinch-zoom (buttons are the dependable zoom); load beyond the 4-run cap; any deployment or external CI. Dashboard component tests use fixtures (labelled in the file); live-data checks are the e2e tests. The topology explains this demo and is not real network traffic.

## Changed files (vs Revision 6)
Modified: `packages/backend/src/demo/engine.ts`, `packages/backend/test/public-demo.test.ts`, `packages/dashboard/src/site/{Demo.tsx,demoApi.ts,panels.tsx,site.css}`, `docs/PUBLIC_DEMO.md`.
Added: `packages/dashboard/src/site/{topology.ts,analytics.ts,Topology.tsx,Analytics.tsx}`, `packages/dashboard/test/topology.test.tsx`, `packages/e2e/test/topology-analytics.test.ts`, this report.
