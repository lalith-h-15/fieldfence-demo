# FieldFence - Final Verification Report (Historical Baseline)

> **Historical snapshot:** This report records the December 2, 2026 verification baseline (**281** automated tests). It is preserved as historical evidence and is superseded by [REVISION_3_REPORT.md](REVISION_3_REPORT.md) for current test counts.

Generated 2026-12-02 (UTC). Host: Linux sandbox, Node.js 22.x, npm. Single machine only.

## 1. Packaging method
* File list = `git ls-files --cached --others --exclude-standard` (tracked + untracked, honouring `.gitignore`), 139 files.
* Excluded by construction: `node_modules/`, `dist/`, `.env` files (packages/backend/.env, packages/target-api/.env), `.demo/`, `data/` + SQLite databases,
  logs, `.git/`, coverage. Verified: no `.env`, `*.db*`, `*.log`, `node_modules`, `dist` entries in the archive.
* Included: all source, tests, docs, package manifests, `package-lock.json`, scripts, `.env.example` files (`packages/backend/.env.example`,
  `packages/target-api/.env.example`, `demo/agent.env.example`; placeholders only).
* No application source was modified during packaging. (Before the packaging request, one type-only fix in `packages/e2e/test/network.test.ts`
  and the verify script's `.env` handling were changed to get `npm run verify` green; those predate packaging.)

## 2. Fresh-extraction verification (the ZIP was extracted to an empty directory; nothing reused from the working tree)
Archive tested: the package content *before* this report was added (identical file set otherwise; see section 4).

| # | Command (cwd = extracted `fieldfence/`) | Exit |
|---|---|---|
| 1 | `unzip fieldfence-prelim.zip` | 0 |
| 2 | `npm install` (54 s order of magnitude; "found 0 vulnerabilities") | 0 |
| 3 | `npm run demo:setup` | 0 |
| 4 | `npm run demo:start` (background; backend :4200 returned HTTP 200) | n/a (long-running, stopped afterwards) |
| 5 | `npm run demo:agent -- clean` | 0 |
| 6 | `npm run demo:agent -- breach` (CONFIRMED_BOPLA=1, risk_flag) | 1 (expected: finding) |
| 7 | `npm run demo:agent -- drift` run directly after `breach` (breach still present, so CONFIRMED_BOPLA=1 + DRIFT=1) | 1 (expected in that order) |
| 8 | `npm run demo:agent -- fix` | 0 |
| 9 | Isolated order: `fix` -> `drift` -> `fix` (drift run: DRIFT=1 only, no BOPLA) | 0 / 0 / 0 |
| 10 | `npm run demo:reset` | 0 |
| 11 | `FIELDFENCE_ORIGINAL_ZIP=<original 2.3.5 zip> npm run verify` (full, incl. e2e) | 0 |

`npm run verify` steps, all PASS: frozen files vs SHA256SUMS; frozen files vs original Revision 2.3.5 ZIP (8/8 byte-identical); secrets scan;
typecheck (all workspaces); tests engine 62/62, contract 6/6, target-api 24/24, agent 59/59, backend 89/89, dashboard 28/28; production build
(dashboard + backend bundle); end-to-end scenarios + two-host simulation 13/13.
Note: demo step 7 is documented behaviour, not a defect - `drift` adds a field on top of whatever the target currently serves; use `fix` between demos.

## 3. Mutation testing (run in the working tree before packaging; not re-run on the extracted copy)
Backend: 38 mutants evaluated, 38 killed, 0 survived (first run left 3 survivors; fixed with new tests / one reachability fix, then re-run).
Agent mutation suite: run earlier in the project; not re-run after the last backend changes.

## 4. Integrity of the final archive
The delivered ZIP = the verified package + this file. Section 2 of `SHA256SUMS.txt` (outside the ZIP) lists the ZIP checksum. The ZIP cannot
contain its own checksum. The final archive was re-extracted and compared file-by-file with the verified extraction (identical apart from this report);
see the packaging transcript in the chat for the exact result.

## 5. NOT verified
* Physical two-computer run (only simulated with separate processes on a non-loopback address).
* Windows / macOS / Node 24 / Firefox / Safari / screen readers / load testing.
* The optional 3D topology was not built.
* The final archive itself was not subjected to the full `npm run verify` (the identical-content prelim archive was).
