# Real-API trial: OWASP Juice Shop (local)

**What this is.** One scan of a real third-party application (OWASP Juice Shop 20.5.0, built from its GitHub source and run locally),
as three roles (two customers, the seeded admin), through the normal `fieldfence-agent` pipeline.

**What this is not.** Juice Shop is *deliberately* vulnerable, so finding problems in it proves the tool runs on a real API, not that it
finds unknown bugs. The `deny` rules and ownership expectations (`FOREIGN` → 403) in `policy.json` / `agent.config.json` were written by the
person running the trial. FieldFence reports where the API disagrees with that policy.

## Result of the run on 2026-12-22 (31 role-checks)
| | count | detail |
|---|---|---|
| Confirmed field leaks (BOPLA) | 4 | `deluxeToken`, `lastLoginIp` returned to a *customer* on `/api/Users/1` and `/api/Users` (2 fields × 2 endpoints × 2 customers; policy: customers must not see them) |
| Broken object ownership (BOLA) | 4 | each customer can read the *other* customer's `/api/Users/{id}` and `/rest/basket/{id}` (HTTP 200, policy expects 403) |
| Review notices (drift) | 4 | admin-only fields on `/api/Cards`, `/api/Addresss` (not auto-allowed); empty basket `Products[]` (frozen empty-array rule) |
| Passed | 19 | incl. function-level denial on `/api/Quantitys/1` (403 for both customers) |

`init` produced the draft from 7 paths × 3 roles (21 rules). It held the two admin-only responses for review. It did **not** (and cannot) flag
`deluxeToken` / `lastLoginIp`: every role sees them, and observation is not authorization. Marking them sensitive was a human decision.

## Deviations from a stock Juice Shop (honest list)
* Built with `npm install --ignore-scripts` + `tsc`; **the Angular frontend was not built**. To pass Juice Shop's startup check, empty placeholder
  files were created for `index.html/styles.css/main.js/polyfills.js/hacking-instructor-*.js`, and `frontend/src/assets` was copied to `frontend/dist/frontend/assets`.
  Only the REST API was exercised.
* The sandbox could not pull the Docker image (registry blocked), and could not reach the LLM/Alchemy endpoints used by a few unrelated challenges.
* User/basket ids (26/27, 6/7) match a fresh start of this version after registering the two customers in order; adjust `agent.config.json`/`policy.json` if yours differ.

## Reproduce
```bash
git clone --depth 1 https://github.com/juice-shop/juice-shop && cd juice-shop
npm install --ignore-scripts && npx tsc && npm rebuild sqlite3
mkdir -p frontend/dist/frontend && cp -r frontend/src/assets frontend/dist/frontend/assets
for f in index.html styles.css main.js polyfills.js hacking-instructor-stub.js; do : > frontend/dist/frontend/$f; done
PORT=3100 node build/app &                       # wait until http://127.0.0.1:3100/rest/admin/application-version answers
cd /path/to/fieldfence
eval "$(node trials/juice-shop/setup-users.mjs)"
npx tsx packages/agent/src/cli.ts run --config trials/juice-shop/agent.config.json --run-label juice-shop-trial   # exit 1 = findings
```
