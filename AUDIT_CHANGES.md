# Changes in the revised package vs the delivered `fieldfence-review.zip`
The original ZIP is untouched (sha256 `ab252b9a…af57f`). `revised.diff` is the full unified diff (excluding node_modules/dist/.env and the lockfile).

| ID | Problem | Files | Fix | Test |
|---|---|---|---|---|
| SEC-01 | Lockfile out of sync, `npm ci` fails | `package-lock.json` | Regenerated with `npm install` (adds e2e workspace + root `engines`) | `npm ci --dry-run` exit 0 |
| SEC-02 | Quadratic `same()` -> 14.6 s event-loop stall | `packages/backend/src/consistency.ts` | Sort each side once; same multiset semantics | `test/audit-fixes.test.ts` SEC-02, SEC-02b |
| SEC-03 | Anyone can lock the admin out of login | `packages/backend/src/app.ts`, `scripts/mutation.js` | Per-username limiter keyed by `ip|username` (per-IP limiter unchanged) | SEC-03 |
| SEC-04 | DB file mode 644 | `packages/backend/src/db.ts` | `chmod 600` on open (no-op on Windows) | SEC-04 |

Behaviour change to be aware of (SEC-03): a distributed attacker using many IPs gets 5 guesses per IP per 15 min instead of 5 total per username;
mitigated by the 12-character non-weak password rule and the per-IP cap of 30 attempts / 15 min. Not changed: SEC-05..SEC-12 (see recommendations).
Verification of the revised package: see [VERIFICATION_REPORT.md](VERIFICATION_REPORT.md) (historical Dec 2, 2026 baseline) and [REVISION_3_REPORT.md](REVISION_3_REPORT.md) (current Revision 3 baseline).
