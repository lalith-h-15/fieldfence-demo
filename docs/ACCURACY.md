# Accuracy: what was measured, and what it does not show

`packages/e2e/test/leak-benchmark.test.ts` plants **20 leaks of different shapes** in a mock API, runs the real agent CLI, and compares the verdicts with
expectations written in the test (not derived from the detector). It also runs **12 benign variations** that must not raise alarms.

| Measured | Result |
|---|---|
| Planted leaks surfaced | **20 of 20** |
| ...as a **confirmed breach**, on the right role and the right field | **19 of 20** |
| ...surfaced only as a **review notice** | **1 of 20** (L09: a denied field returned as an *empty array*) |
| Confirmed breach raised on a role that should not be flagged | 0 |
| Benign endpoints / role-checks | 12 / 36 |
| False **confirmed** findings on benign variations | **0** |
| Review notices on benign variations | 3 role-checks, all from one case (C06: an *allowed* list becoming empty) |

Shapes covered: top-level, nested (2 and 4 levels), inside arrays (all items / only the 2nd), envelope-wrapped, null / empty string / `false` / `0` /
empty array / number / 8 KB string / unicode values, `$` and `-` in keys, a case-variant key, object-valued fields, leaks to one role only, an admin-only field
leaked to faculty, and a leak to two roles at once.

**Why L09 is a review notice, not a breach.** By the frozen container rule an empty array has no child fields to judge, so a denied field returned as `[]`
can only be `UNREVIEWED_CONTAINER`. The frozen specification wins; this is documented rather than worked around. Likewise an *allowed* list that becomes empty
is reported for review. On the slide say "20 of 20 surfaced, 19 as confirmed leaks", not "20 of 20 caught, 0 false alarms".

## What this does not show
* The 20 leaks were written by the people who wrote the tool, against a mock API. It is a regression self-test of known leak **shapes**, **not** an independent measurement of recall on real systems.
* It detects what the **policy** says is forbidden. A field that nobody put in the policy, or that every role is allowed to see, is not a leak to FieldFence (see INIT.md).
* Out of scope by design: a leak by *value* in a permitted field (that is BOLA, checked via ownership expectations), renamed/aliased fields, non-JSON bodies, root-level JSON arrays, leaks that appear only on write methods.
* The real-API trial (trials/juice-shop) is a single run on a deliberately vulnerable app, with policy written by the person running it.

Reproduce: `npx tsx --test packages/e2e/test/leak-benchmark.test.ts` (look for the `ACCURACY_*` lines).
