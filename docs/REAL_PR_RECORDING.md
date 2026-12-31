# Recording the gate on a real GitHub PR (maintainer checklist)

This repository's CI action has been rehearsed locally (`npm run ci:demo`) but **has not been run on GitHub**. Only a person with a GitHub account can do this; nothing here was executed on GitHub.

1. Create a **new private** GitHub repo and push this project (do not overwrite an existing repo).
2. No GitHub Secrets are required for the built-in self-contained workflow: `.github/workflows/fieldfence.yml` starts the demo target API with throwaway random tokens generated via `openssl rand -hex 24`. (If you point the workflow at your own API, store its tokens in *Settings → Secrets* and reference them by env-var name only.)
3. Confirm `.github/workflows/fieldfence.yml` uses `ci/agent.config.json` and `ci/fieldfence.overrides.json`.
4. Open a PR that exposes a **denied** field so the check genuinely exits `1` (red):
   - **Option A (no overrides edit needed):** run `node packages/target-api/scripts/dev-change.js add risk_flag` and commit it (`risk_flag` is already denied for `s101` in `demo/policy.json`, so the check exits `1`).
   - **Option B (review-decision flow):** first commit a `deny` entry for `grade_explanation` under `s101|/api/students/101/marks` in `ci/fieldfence.overrides.json` on `main`, then open a PR running `node packages/target-api/scripts/dev-change.js add grade_explanation`. Note: with the default empty `ci/fieldfence.overrides.json` (`"rules": {}`), adding `grade_explanation` alone exits `0` (unreviewed DRIFT), not `1`.
5. Record 30 seconds: the PR page, the red `fieldfence` check, and the failing log lines. Then push a fix commit (`node packages/target-api/scripts/dev-change.js reset`) and record the green check.
6. Only after you have actually seen both results on GitHub, say "run on GitHub" in the deck. Until then say "rehearsed locally".
