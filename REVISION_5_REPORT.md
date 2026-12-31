# Revision 5 — what changed and what was verified

Builds on Revision 4. Original Revision 2.3.5 frozen files are untouched (hash-checked by `npm run verify`).

## Added
1. **Sensitive-name flag (flag-only).** `packages/contract/src/sensitive.ts`; used by `init` (warning + `_draft.sensitive_allowed`) and the dashboard Review queue (badge). It never changes an allow/deny decision. Test proves a sensitive name and an innocent name produce the same draft.
2. **Fuzz tests** `packages/agent/test/fuzz.test.ts` (~3,100 hostile/random bodies, seeded). See `docs/FUZZ.md`.
3. **Custom policy keys in the review queue.** Optional `policy_key` on a run result (sent only when custom), queue grouped by the real key, decisions and exported overrides use it. No DB migration (read from stored `result_json`). Covered by contract, agent, backend and an end-to-end test.
4. **Supply-chain checks.** `npm run check:lock` (also in `verify`), `npm run sbom` (CycloneDX), `npm run check:repro`. See `docs/SUPPLY_CHAIN.md`.
5. **One-page summary** `docs/FieldFence_one_page.pdf`.

## Bugs the fuzzer found in our own code (fixed, each with a regression test)
- A response nested ~5,000 levels deep threw `RangeError` out of the agent and **crashed the whole run**.
- A 200,000-character key or an empty-string key produced a result the backend contract rejects, so **one hostile API could block the whole upload**.
- More than 20,000 fields (observations) or more than 5,000 findings (evidence) did the same.
All now fail closed: operational error `UNSUPPORTED_STRUCTURE`, BOPLA not evaluated, no values recorded, never PASS.
Consequence to know: a legitimate response with more than 20,000 fields is now reported as unsupported instead of failing the upload.

## Verified (this tree, full run)
- `FIELDFENCE_ORIGINAL_ZIP=… npm run verify`: exit 0. Frozen hashes match; secrets scan; lockfile integrity; typecheck; build; e2e scenarios.
- Tests: **333** (engine 62, contract 8, target-api 27, agent 77, backend 105, dashboard 35, end-to-end 19).
- Mutation tests re-run: backend **52/52** killed; agent **42/42** non-equivalent killed (44 evaluated, 2 documented equivalent). One survivor was found on the first agent run (observation-count cap untested), a test was added, and it was re-run.
- Dashboard build identical across two clean builds on one machine.

## NOT done / NOT verified
- **Second real target: done separately, see `evidence/conduit-realworld/EVIDENCE_REPORT.md`.** RealWorld "Conduit" (Express + Sequelize, commit 5e127d8, run on SQLite): 16 checks, 0 confirmed BOPLA, 11 unreviewed drift (`followersCount`), 5 PASS (1 vacuous: empty list). The policy was fixed from the public spec before scanning; the scan does not show recall because the target has no credential leak. The Prisma implementation could not run here (engine download blocked).
- Any GitHub Actions run; any recorded clip; DAST scanner; Postman itself; cross-machine reproducible builds; release signing.
- Same author wrote the tool, tests, baselines and fuzzers; not an independent review.
