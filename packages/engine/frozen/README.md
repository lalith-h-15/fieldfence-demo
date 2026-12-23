# FieldFence Revision 2.3.5 — Artifact Package & Benchmark Manifests

This directory contains the verified, frozen Revision 2.3.5 specification artifacts, manifests, and validation test suites for FieldFence.

## Package Inventory

- `manifest.base.json`: Base benchmark manifest containing **exactly 60 discrete execution objects** (30 logical cases across v1 and v2).
- `manifest.extended.json`: Extended benchmark manifest containing **exactly 62 discrete execution objects** (identical 60 base records plus `C08_v1` and `C08_v2`).
- `generate-manifests.js`: Canonical manifest generator script ensuring consistency across versions and profiles.
- `validator.js`: Strict runtime manifest validator inspecting types, required fields, case coverage, status invariants, BOPLA response eligibility, and drift consistency.
- `matcher.js`: Shared policy matcher implementing the canonical `PolicyState` enum (`EXPLICITLY_DENIED`, `ALLOWED`, `UNREVIEWED`) with explicit deny overriding wildcard allow.
- `metrics.js`: Closed-universe metric evaluator preserving 4-tuple identity (`<version, identity, endpoint, property_path>`) and calculating TP, FP, FN, TN, and drift counts.
- `test-all.js`: Comprehensive 34-test acceptance suite covering deep equality, negative validator guards, BFLA response classification, transport handling, BOPLA response eligibility, empty array semantics, and metric confusion matrices.

## Running Verification

To execute the complete acceptance test suite:
```bash
node test-all.js
```

All 34 tests run locally with Node.js and validate the frozen specification contracts.
