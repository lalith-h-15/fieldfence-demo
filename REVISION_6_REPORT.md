# Revision 6 — Public experience and interactive demo

Base: `fieldfence-revision-5-clean.zip` (preserved, unmodified). Engine Revision 2.3.5 files unchanged (frozen-file checksum check passes).

## Delivered
* Public landing (`/`) and interactive demo (`/demo`), no login, no cookies. Admin dashboard moved to `/console/`, login unchanged.
* Public API `/api/public/v1` (status, manifest, create/get/advance/reset run). Per-run isolation: private target API on a random loopback port, random tokens, in-memory SQLite, real agent + frozen engine + real backend ingest/verification.
* Simulated and labelled in API and UI: the pull request / code change and the CI pipeline graph. The gate exit code is the agent's real one. Not GitHub Actions.
* Pause / resume / step / replay / reset, request+response viewer with field badges, code and JSON diff, findings, BOPLA explainer, pipeline, log, glossary.
* Rate limits, concurrency cap, TTL, CSRF + Origin on POST, id validation, 1 kB body limit, kill switch `FIELDFENCE_PUBLIC_DEMO`.

## Verification actually executed (fresh results, this revision)
| Check | Result |
|---|---|
| `npm run verify` (frozen files, secrets, lockfile, typecheck, all workspace tests, production build, e2e scenarios) | exit 0, all PASS |
| Tests (pass/fail/skip) | engine 62/0/0, contract 8/0/0, target-api 27/0/0, agent 77/0/0, backend 116/0/0 (105 existing + 11 new), e2e 20/0/0 (19 + 1 new), dashboard 39/0 (35 + 4 new) |
| Mutation | backend 52/52 killed; agent 42/42 (2 equivalent) |
| `npm run ci:demo` | exit 0 (green → red → fixed → allowed; local simulation) |
| `npm run check:lock` | ok, 257 packages |
| Headless Chrome (Playwright) at 1366 px and 390 px against the built server | landing → demo → all 7 stages, pause held state, resume, summary, replay; 0 console errors, 0 external requests, no horizontal scroll, no cookies |
| New tests | public read access without login; admin/agent endpoints still 401; no secrets in responses; full lifecycle incl. reset/replay; non-hardcoded results; production DB untouched; validation; limits; idle expiry; isolation; kill switch; real-HTTP e2e on the built site |

## Not verified
Real phones / Safari / Firefox, screen readers, any external hosting, GitHub Actions, load beyond the 4-run cap, a fresh-clone run on another machine. Nothing was pushed or deployed.

## Changed files
Modified: `package-lock.json`, `packages/backend/{package.json,tsconfig.json,src/app.ts,src/config.ts,src/server.ts,test/fixtures.ts}`, `packages/dashboard/src/{main.tsx,pages/Login.tsx}`, `README.md`, `docs/{KNOWN_LIMITATIONS,TWO_COMPUTER}.md`.
Added: `packages/backend/src/demo/{engine,routes,jsondiff}.ts`, `packages/backend/test/public-demo.test.ts`, `packages/dashboard/src/site/{SiteApp,Landing,Demo,panels,demoApi,glossary}.tsx|ts`, `site.css`, `packages/dashboard/test/site.test.tsx`, `packages/e2e/test/public-site.test.ts`, `docs/PUBLIC_DEMO.md`, this report.
Dependencies: no new third-party packages; `@fieldfence/agent` (workspace) moved to runtime deps and `@fieldfence/target-api` (workspace) added for the in-process demo.

Deployment and limitations: see docs/PUBLIC_DEMO.md.
