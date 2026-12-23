# Classification truth table

FieldFence never asks an LLM (or anything probabilistic) to decide. Every decision is a lookup in the frozen
Revision 2.3.5 rules, re-derived by the backend before anything is stored.

## 1. Property level (frozen engine, `decide()`)

| Policy state | Property in response | Decision | Meaning |
|---|---|---|---|
| EXPLICITLY_DENIED | PRESENT | `ALERT_BREACH` | confirmed BOPLA |
| EXPLICITLY_DENIED | ABSENT | `PASS_DENIED_ABSENT` | correctly hidden |
| EXPLICITLY_ALLOWED | PRESENT / ABSENT | `PASS_ALLOWED` / `PASS_ALLOWED_ABSENT` | fine |
| UNREVIEWED | PRESENT | `ALERT_DRIFT` | **review item, not a vulnerability** |
| UNREVIEWED | ABSENT | `PASS_UNREVIEWED_ABSENT` | nothing to review |
| UNREVIEWED empty-array container | – | `UNREVIEWED_CONTAINER` | drift (review item) |

BOPLA is only evaluated on an **actual 2xx JSON response that is not 204**. A 4xx/5xx/204/non-JSON body is never inspected.

## 2. Execution verdict (`deriveVerdict`, shared by agent and backend; first match wins)

| # | Condition | Verdict | Exit code | Dashboard category |
|---|---|---|---|---|
| 1 | any `ALERT_BREACH` | `CONFIRMED_BOPLA` | 1 | SECURITY / HIGH |
| 2 | expected denial answered with success (function-level) | `BFLA_VIOLATION` | 1 | SECURITY / CRITICAL |
| 3 | foreign object answered with success (object-level) | `BOLA_VIOLATION` | 1 | SECURITY / HIGH |
| 4 | transport/auth/size/JSON failure (`operational_error`) | `OPERATIONAL_ERROR` | 3 | OPERATIONAL / INFO |
| 5 | status assertion failed, or 5xx | `STATUS_ASSERTION_FAILED` | 1 | CHECK_FAILURE / MEDIUM |
| 6 | any `ALERT_DRIFT` (and nothing above) | `DRIFT` | **0** (1 with `--fail-on-drift`) | DRIFT / REVIEW |
| 7 | 2xx but not eligible for BOPLA / no policy configured | `NOT_EVALUATED` | 0 | – |
| 8 | otherwise | `PASS` | 0 | – |

Rules worth stating explicitly:

* **A 5xx is never BOPLA.** It exits 1 (the check failed) and is stored as `STATUS_ASSERTION_FAILED`/`OPERATIONAL`, never `CONFIRMED_BOPLA`.
* **Drift is never a confirmed vulnerability** – in the CLI, the API, the SSE events and every dashboard label. It has its own category, its own severity (`REVIEW`) and its own wording.
* **Operational errors are neither clean nor findings.** A target that is down yields exit 3 and `OPERATIONAL_ERROR`, never PASS and never a security finding.
* A confirmed 4xx denial where a denial was expected is `PASS`, not `NOT_EVALUATED`.
* The same executions can carry several findings (e.g. a BFLA violation plus a failed status assertion); the *verdict* shows the highest priority one.

Every combination above is covered by `packages/contract/test/verdict.test.ts` (truth table + priority order), the agent
classification tests, the backend consistency tests ("lie" rejections) and the backend mutation suite.

## 3. Exit codes

`0` success / clean (drift alone) · `1` finding or check failure · `2` usage/config error (no request made) · `3` operational error (result incomplete) · `4` submission to the backend failed.

## 4. What the backend refuses (HTTP 422 `INCONSISTENT_RESULT`)

A submission is rejected, atomically and with no side effects, when any claimed fact contradicts the frozen rules: a decision that
does not follow from `policy_state + presence`; breach/drift lists that differ from the observations; BOPLA claimed for a non-2xx/204
response; a 5xx classified as anything but a status failure; a verdict that is not the one derived from the submitted facts; an exit
code that contradicts the verdict; evidence that does not correspond one-to-one with the breach/drift paths; mismatching `run_id`s;
duplicate execution ids; timestamps in the future or outside the run window.

## 5. BOLA mapping – benchmark-derived MVP

The object-level mapping (`object_access` OWN/FOREIGN + `denial_scope`) is taken from the frozen benchmark manifest and is an
**MVP**: it recognises the ownership/denial patterns the manifest exercises (own object → 2xx expected, foreign object → denial
expected) and flags a foreign-object 2xx as `BOLA_VIOLATION`. It does not infer ownership on its own, does not model multi-tenant
hierarchies, and does not detect BOLA through list endpoints or indirect references. Treat a clean BOLA result as "the configured
ownership checks passed", not as proof of object-level authorization.
