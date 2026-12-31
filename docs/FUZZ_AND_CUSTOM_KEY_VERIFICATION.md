# Fuzz testing and custom policy keys: verification report (Revision 5)

All numbers are from the full `npm run verify` run on the final tree and on a fresh extraction of the zip.

## Fuzz testing (`packages/agent/test/fuzz.test.ts`)
- 6 tests, about 3,100 generated bodies, seeded (`FUZZ_SEED`, default 20261231). Properties asserted per body: no throw/hang, result passes `ExecutionResultSchema`, no response value (a planted `CANARY_` string) appears in the result, an unusable body is never PASS.
- Defects found in our own code and fixed (each has a regression test): ~5,000-level nesting crashed the run with `RangeError`; a 200,000-char or empty key made the result violate the backend contract; >20,000 observations or >5,000 evidence entries did the same. All now fail closed as `UNSUPPORTED_STRUCTURE`.
- Trade-off introduced: a legitimate response with more than 20,000 fields is now reported unsupported.
- Mutation testing of that code: agent 42/42 non-equivalent mutants killed (44 evaluated, 2 documented equivalent). The first run had one survivor (observation cap untested); a test was added and it was killed on re-run.
- Not covered: backend HTTP fuzzing, dashboard, policy/config files, multi-megabyte bodies (only lightly).

## Custom policy keys
- Endpoints may set `policy_key` different from `identity|path`. Revision 5 carries it on the result (only when custom), the backend groups the review queue by the real key, and decisions and exported overrides use it. No DB migration.
- Evidence: contract schema test; agent test that the key is emitted only when custom; 2 backend tests; end-to-end `review-loop-custom-key.test.ts` (renames the demo key to `custom-student-marks`, then Block -> run red -> Allow -> run green).
- Mutation: backend 52/52 killed (3 mutants added for this).

## Test totals
333 = engine 62, contract 8, target-api 27, agent 77, backend 105, dashboard 35, end-to-end 19.

## Not verified
Any GitHub Actions run; cross-machine reproducible builds; independent review (same author).
