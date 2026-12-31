# Revision 4 — what changed and what was verified

Builds on Revision 3 (unchanged files keep their Revision 3 behaviour). Original Revision 2.3.5 frozen files are untouched.

## Added
- `docs/COMPARISON.md` + `packages/e2e/test/baseline-comparison.test.ts`: the same 20 planted leaks and 12 benign variations judged by four alternatives (default JSON Schema, strict shared schema, strict per-role schema, sensitive-name assertion), using real `ajv`.
- `packages/e2e/test/leak-fixtures.ts`: the fixtures moved out of `leak-benchmark.test.ts` so both tests share them (no behaviour change; the benchmark still reports 19 confirmed + 1 review, 0 false confirmed).
- `scripts/ci-demo.mjs` now shows the full loop: green on main → red on the PR → green after the fix → green after a recorded Allow decision.
- `docs/PITCH_DEMO.md` updated; `docs/REAL_PR_RECORDING.md` lists what only a GitHub account holder can do.
- New dev dependency: `ajv@8` (e2e workspace only).

## Findings (reported as measured)
| Approach | Leaks caught | Wrong role | False alarms |
|---|---|---|---|
| Default JSON Schema | 0/20 | 0 | 0/36 |
| Strict schema, one for all roles | 20/20 | 1 | 1/36 |
| Strict schema, per role (hand-written) | 20/20 | 0 | 0/36 |
| Sensitive-name assertion | 8/20 | 1 | 1/36 |
| FieldFence | 19 confirmed + 1 review | 0 | 0 confirmed |

A hand-maintained strict per-role schema matches FieldFence on detection. FieldFence's claimed difference is workflow (derived policy, review queue, history, gate, no body upload), which this test does not measure.

## Verified in this revision
- `FIELDFENCE_ORIGINAL_ZIP=… npm run verify`: exit 0. Frozen hashes match; typecheck clean; 319 tests (engine 62, contract 6, target-api 27, agent 69, backend 103, dashboard 34, e2e 18); build; e2e scenarios.
- `npm run ci:demo`: exit 0 (0 → 1 → 0 → 0), local simulation.

## NOT verified
- Any GitHub Actions run; any recorded clip; any DAST scanner (none installed or run); Postman itself (the name assertion stands in for it).
- Mutation tests were not re-run in this revision (no backend/agent source changed since Revision 3, where they were 49/49 and 33/33).
- Same author wrote the tool, the tests and the baselines: not an independent review.
