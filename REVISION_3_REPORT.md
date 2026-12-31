# Revision 3: top-5 improvements, with an honest verification record

Base: the audited copy (revision 2 + audit fixes SEC-01..04). The delivered review ZIP (sha256 `ab252b9a…af57f`) and the first revised ZIP (`e60893f7…eb52`) were not modified.
The frozen engine (Revision 2.3.5) is byte-identical to the original ZIP (checked by `npm run verify`).

| # | Improvement | Where | Evidence |
|---|---|---|---|
| 1 | Review queue + history (Allow / Block / Waive; who, what, when, why) | `packages/backend/src/reviews.ts`, dashboard `Review.tsx`, agent `--apply-reviews` / `--policy-overrides`, docs/REVIEW_WORKFLOW.md | backend 10 review tests; 11/11 review mutants killed (backend) + 5 agent mutants; dashboard 6 tests; e2e `review-loop.test.ts` (drift → Block → exit 1 → Allow → exit 0 → fail-closed exit 3) |
| 2 | Real-API trial | `trials/juice-shop/` | one local run on OWASP Juice Shop 20.5.0 (API only): 31 role-checks, 4 field leaks, 4 BOLA, 4 review notices, 19 pass; limits in its README |
| 3 | CI gate | `.github/actions/fieldfence`, `.github/workflows/fieldfence.yml`, `ci/`, `npm run ci:demo` | local rehearsal green→red exit 0→1; action shell block executed locally. **Not run on GitHub; no recorded clip.** |
| 4 | `fieldfence-agent init` | `packages/agent/src/init.ts`, docs/INIT.md | 9 unit tests + e2e `init.test.ts` against the real target API; also used on Juice Shop |
| 5 | Accuracy + opening demo | `packages/e2e/test/leak-benchmark.test.ts`, docs/ACCURACY.md; `/portal` in target-api, docs/PITCH_DEMO.md | 20/20 surfaced, **19/20 confirmed**, 1 review-only (empty array, frozen rule); 0 false confirmed on 36 benign checks; portal verified in headless Chromium (screenshots, no console errors) |

## Commands run on the final tree (all exit 0)
| Command | Result |
|---|---|
| `FIELDFENCE_ORIGINAL_ZIP=…revision-2.3.5.zip npm run verify` | exit 0 (Revision 3 snapshot): frozen hashes + original-ZIP match, secrets scan, typecheck (7 workspaces), tests: engine 62, contract 6, target-api 27, agent 69, backend 103, dashboard 34, e2e 17 (**318**), production build, e2e scenarios |
| Post-`e080faa` verified baseline (before Topology/CRLF fixes) | **327** unique tests: engine 62, contract 6, target-api 27, agent 69, backend **111** (+8 in `reviewer-auth.test.ts`), dashboard **35** (+1 in `app.test.tsx`), e2e 17 |
| Post-audit fixes (`Windows / Node v24.15.0`) | **329** unique tests (**328 pass, 0 fail, 1 skipped** `SEC-04` `chmod 600` on Windows): engine 62/62, contract 6/6, target-api 27/27, agent 69/69, backend 111/112 (+1 Windows skip), dashboard 36/36, e2e 17/17 |
| `npm run mutation -w @fieldfence/backend` | exit 0: 49 evaluated, 49 killed |
| `npm run mutation -w @fieldfence/agent` | exit 0: 34 evaluated, 33 killed, 1 documented equivalent (33/33 of the non-equivalent) |
| `node scripts/ci-demo.mjs` | exit 0: main exit 0, PR exit 1 |

Mutation testing found 5 test gaps in the new review code (newest-decision-wins, expiry bounds, unsupported paths, redirect refusal, non-200 fail-open); tests were added and the mutants now die.
A first draft of the accuracy test reported 19/20 and 3 benign "alarms"; both were the frozen empty-array container rule, not bugs. They are reported as such rather than hidden or "fixed" by changing the spec.

## Not verified
GitHub Actions run; any recorded clip; the Juice Shop Angular UI and Docker image; physical two-computer run; Firefox/Safari; Windows/macOS; screen readers; load testing.
Same-author caveat from the audit still applies: this was built and reviewed by the same model, so it is not an independent security review.
