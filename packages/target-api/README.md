# @fieldfence/target-api: the demo target

A real Express API (4 identities, 5 GET endpoints) whose **response serializer** is the thing a
"developer" changes to cause a BOPLA regression.

```bash
npm run gen-env   -w @fieldfence/target-api      # once: writes .env with random tokens (git-ignored)
npm run start     -w @fieldfence/target-api      # http://127.0.0.1:4100, TARGET_MODE=demo (clean)

node packages/target-api/scripts/dev-change.js add risk_flag          # the developer's change
node packages/target-api/scripts/dev-change.js add grade_explanation  # a second, unreviewed field
node packages/target-api/scripts/dev-change.js status
npm run reset     -w @fieldfence/target-api      # restore the clean v1 serializer
```
Restart the API after every change (code is loaded at startup; there is no hot reload).

* `src/live/serializer.ts`: the file that gets edited. `src/variants/serializer.v1.ts` is clean, `v2.ts` is v1 plus exactly the two added lines.
* `TARGET_MODE=demo`: authorization is correct and nothing leaks except what the serializer change adds.
* `TARGET_MODE=benchmark`: additionally reproduces the frozen benchmark's seeded defects (P01-P08 leaks, F01, O01, O02). Used by the 62-execution replay test, never for the demo.
