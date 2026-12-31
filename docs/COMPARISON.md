# FieldFence vs. the usual alternatives (measured, with limits)

**Question a reviewer will ask:** "Why not just use schema validation, Postman assertions or a scanner?"

## What was measured

`packages/e2e/test/baseline-comparison.test.ts` runs the **same 20 planted leaks and 12 benign variations** used by `leak-benchmark.test.ts` through four alternative approaches. All four are real code (the schema ones use `ajv`). They were written before the numbers were seen and were not tuned to the fixtures.

| Approach | Leaks caught (of 20) | Flagged on the wrong role | False alarms (of 36 benign role-checks) |
|---|---|---|---|
| JSON Schema, default (additional properties allowed) | **0** | 0 | 0 |
| JSON Schema, strict, one schema for all roles | 20 | 1 | 1 |
| JSON Schema, strict, hand-written per role | **20** | 0 | 0 |
| Sensitive-name denylist (Postman-style assertion) | 8 | 1 | 1 |
| **FieldFence** (from `leak-benchmark.test.ts`) | **19 confirmed + 1 review-only** | 0 | 0 confirmed (3 review notices, all the empty-list case) |

## What this does and does not show

- **On raw detection, a hand-maintained strict per-role schema ties FieldFence, and is slightly ahead on the empty-array case** (it flags `disciplinary: []` as a failure; FieldFence surfaces it for review because the frozen rules say an empty list has no children to judge). We do not claim FieldFence detects more leaks than a well-kept strict schema.
- **The default way people use schemas catches nothing.** Without `additionalProperties: false`, extra fields pass. Most OpenAPI response schemas are written this way.
- **One shared strict schema cannot express role differences.** An admin-only field either fails for admins or is allowed for everyone.
- **Name-based assertions only find names someone thought of in advance.** 8 of 20 here, and they also flag legitimate admin fields.

## Where FieldFence is different (not measured by this test)

These are workflow properties, described, not benchmarked:

1. **The policy is derived and reviewed, not hand-written.** `fieldfence init` drafts an allow-list from what each role actually receives, treating "seen by some roles only" as needing review. A strict per-role schema has to be authored and kept current by a person.
2. **New fields get a decision, not just a failure.** Drift goes to a review queue (Allow / Block / Waive with reviewer, reason and optional expiry), the decision is append-only history, and the CI gate fails on a Blocked field.
3. **Identity is first-class.** Every check is "role X reading path Y", with a per-role verdict and field-path report, instead of one schema per response.
4. **No response bodies are uploaded by default,** and no LLM makes authorization decisions.

Whether those properties are worth more than the cost of adopting another tool is a judgment this repository cannot settle by itself. A team that already maintains strict per-role schemas and reviews every change to them gets the same detection.

## Limits

- Authored fixtures, authored baselines, same authors as the tool. This is a self-test of detection shapes, not a real-world recall number.
- The denylist is one plausible list (`ssn|password|secret|token|salary|income|private|internal|debug|admin`); a different list gives a different count.
- No DAST scanner was run: none could be installed and run in the build sandbox, so no DAST numbers are claimed.
- Postman itself was not run; the denylist stands in for "assertions on key names".
