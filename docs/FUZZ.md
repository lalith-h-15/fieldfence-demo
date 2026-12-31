# Hostile-response fuzzing (agent)

`packages/agent/test/fuzz.test.ts` feeds the real `runExecution` ~3,100 hostile and random response bodies (seeded; override with `FUZZ_SEED`). For every body it asserts: no throw and no hang; the result is a valid `ExecutionResult`; **no response value appears anywhere in the result** (only property paths do); and an unusable body is never a PASS.

## What it found (all fixed in Revision 5, each pinned by a regression test)
| Hostile input | Before | Now |
|---|---|---|
| Body nested ~5,000 levels deep | `RangeError` escaped and **crashed the whole run** | contained: operational error `UNSUPPORTED_STRUCTURE`, never PASS |
| A 200,000-character key, or an empty-string key | the result broke the contract, so the **backend would reject the entire upload** | failed closed (`UNSUPPORTED_STRUCTURE`) |
| 100,000 distinct fields (or 6,000, which exceeds the 5,000-evidence cap) | result exceeded contract array limits, same upload rejection | failed closed |

"Failed closed" means the check is reported as an operational error, BOPLA is marked not evaluated, no values are recorded, and the verdict is never PASS. A response a tool cannot judge is surfaced, not silently passed.

## Limits
- Robustness testing of the agent path with generated inputs; it is not a proof and not coverage of the frozen engine's internals.
- It covers response bodies. It does not fuzz the backend's HTTP surface, the dashboard, or the policy/config files.
- Byte-level mutation of valid UTF-8 and multi-megabyte bodies are only lightly covered (see the test file for the exact cases).
