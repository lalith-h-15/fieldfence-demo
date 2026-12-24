# Known limitations (read before presenting)

## Not verified / not done
* **Two physical computers**: never run. Simulated with separate processes on a non-loopback address (see TWO_COMPUTER.md). Firewalls, Wi-Fi isolation, VPNs untested.
* **3D topology (optional, Part D) was not built.** The 2D SVG topology on the Overview page is the shipped version; it shows real agents/targets only. Nothing decorative or simulated exists in the UI.
* **Screen readers were not used.** Accessibility work: landmarks, skip link, labelled controls, table headers/captions, `aria-live` status, non-colour status cues (glyph + text), focus rings, reduced-motion, light/dark. Automated checks via Testing Library roles only; no axe audit, no manual NVDA/VoiceOver pass.
* **Browsers**: the dashboard was exercised in headless Chrome (Playwright) at 1280px and 390px. Firefox/Safari untested.
* **Windows/macOS**: development and all test runs were on Linux (Node 22.23). The scripts avoid bash and use Node APIs, but they have not been run on Windows or macOS.
* **Node 24**: not tested (the sandbox has Node 22). `node:sqlite` is the same API; expect it to work, unverified.
* Load/soak testing: none. Limits are sensible defaults, not measured capacity.

## Added in revision 3 (review queue, init, CI gate, accuracy, real-API trial)
* **GitHub Actions: push run passed (Run 3); PR run unverified.** Workflow run #3 ([`51520673367`](https://github.com/lalith-h-15/fieldfence-demo/actions/runs/51520673367), `push` event on commit `56fbcf573ec8262b10b7fda0248456e1641b8e5e`) completed with conclusion `success`. Earlier push runs #1 and #2 failed. No `pull_request`-triggered run exists in Actions history, so PR check execution is unverified. **No recorded clip.**
* **Real-API trial:** one local run of OWASP Juice Shop 20.5.0 (API only, frontend not built; see trials/juice-shop/README.md). Deny rules and ownership expectations were written by the person running it. Docker image could not be pulled (registry blocked).
* **Accuracy numbers** are a self-test on planted leak shapes (ACCURACY.md): 20/20 surfaced but 19/20 as confirmed (empty-array leaks are review-only by the frozen rule). Not an independent measurement.
* The review key assumes the default `identity|path` policy key; custom policy keys are not reviewable. Paths the policy syntax cannot express (e.g. a space in a key) are refused with 422.
* `fieldfence-agent init` drafts from what roles *receive*; it cannot know a field every role receives is sensitive. A human must review the draft.
* The Review page's own Vitest tests use a fake backend; the real decision→agent→exit-code loop is covered by the e2e test (`review-loop.test.ts`), not by a browser.
* `mode` labelling of runs (audit finding SEC-06) is unchanged.

## Product limits
* **BOLA is a benchmark-derived MVP** (see CLASSIFICATION.md §5): it checks the ownership/denial pairs you configure.
* The engine, policy and manifest are the frozen Revision 2.3.5 ones: GET requests, JSON responses, property-level policy. No write methods, no GraphQL, no auth-flow testing, no response-header or error-message analysis.
* The backend verifies *consistency with the frozen rules*, not that an agent honestly contacted the target.
* Two dashboard roles exist (`admin` and limited `reviewer`): `reviewer` sessions can view dashboard data, inspect/submit Allow/Block/Waive decisions, view review history/export, and (in hosted demo mode only) trigger fixed `/demo/scan` and `/demo/reset` controls, but are blocked (`403`) from agent management (`GET /agents`, `POST /agents`, `POST /agents/:id/revoke`) and `GET /system`. No MFA; no general audit trail of dashboard actions (only `review_decisions` is append-only); no per-agent target scoping.
* Plain HTTP unless you add TLS; rate limits are in-memory; SQLite is unencrypted at rest; single backend instance (no clustering).
* SSE replay keeps the newest `FIELDFENCE_EVENT_RETENTION` events (default 5000). A client offline longer gets a `reset` and re-reads over REST (correct, but not incremental). `finding.created` events are capped at 100 per run (the run event carries the total; REST is complete).
* `demo:reset` deletes data under a running backend; reload the page / restart the backend afterwards.
* The target API's live serializer is edited in place by `demo:agent breach|drift` (that *is* the demo). `demo:reset` or `node packages/target-api/scripts/dev-change.js reset` restores the clean v1 file.
* Operational classification depends on the agent's view: a target that answers 200 with garbage JSON is `OPERATIONAL_ERROR (INVALID_JSON)`, not a finding.
* Timestamps from the agent are trusted within a 5-minute window of the server clock (clock skew beyond that → 422).
* `node:sqlite` is marked experimental by Node.js; pin the Node version for the demo.
