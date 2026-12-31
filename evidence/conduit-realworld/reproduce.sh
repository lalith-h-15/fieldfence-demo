#!/usr/bin/env bash
# Reproduces the Conduit scan in a scratch folder. Needs: node >=22, git, npm, network access to github.com + registry.npmjs.org.
# Nothing is installed into this repository or into the target clone; the API runs on 127.0.0.1 only and is stopped at the end.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
S="${SCRATCH:-$(mktemp -d)}"; PORT=3199; COMMIT=5e127d8569b300e0a21dc2c20ea680da4967b1aa
git clone https://github.com/TonyMckes/conduit-realworld-example-app "$S/app" && git -C "$S/app" checkout "$COMMIT"
(cd "$S/app" && npm ci)
mkdir -p "$S/shim" && (cd "$S/shim" && npm init -y >/dev/null && npm i sqlite3@6.0.1)   # the app ships only a Postgres driver
(cd "$S/app/backend" && NODE_PATH="$S/shim/node_modules" DEV_DB_DIALECT=sqlite DEV_DB_HOSTNAME="$S/db.sqlite" PORT="$PORT" JWT_KEY=scratch-only exec node index.js >"$S/server.log" 2>&1 & echo $! >"$S/pid")
trap 'kill $(cat "$S/pid") 2>/dev/null || true' EXIT; sleep 6
B=http://127.0.0.1:$PORT/api; J='content-type: application/json'
tok(){ node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).user.token))'; }
TA=$(curl -s -X POST $B/users -H "$J" -d '{"user":{"username":"alice","email":"alice@example.test","password":"Pw-alice-1"}}' | tok)
TB=$(curl -s -X POST $B/users -H "$J" -d '{"user":{"username":"bob","email":"bob@example.test","password":"Pw-bob-1"}}' | tok)
curl -s -X POST $B/articles -H "$J" -H "Authorization: Bearer $TA" -d '{"article":{"title":"fieldfence review article","description":"d","body":"b","tagList":["security","testing"]}}' >/dev/null
curl -s -X POST $B/articles/fieldfence-review-article/comments -H "$J" -H "Authorization: Bearer $TB" -d '{"comment":{"body":"nice"}}' >/dev/null
curl -s -X POST $B/profiles/alice/follow -H "Authorization: Bearer $TB" >/dev/null
export CONDUIT_TOKEN_ALICE=$TA CONDUIT_TOKEN_BOB=$TB FIELDFENCE_EVIDENCE_KEY=scratch-evidence-key-0123456789abcdef0123456789ab
cd "$HERE"; sha256sum -c <(head -2 PRE_SCAN_HASHES.txt) --quiet && echo "policy/config unchanged since freeze"
npx --prefix "$ROOT" tsx "$ROOT/packages/agent/src/cli.ts" run --config agent.config.json --run-label conduit-5e127d8 --out "$S/scan-result.json" && rc=0 || rc=$?
# agent exit codes: 0 clean/drift-only, 1 confirmed finding, 3 operational failure (e.g. API down) -> that is NOT a successful scan
[ "$rc" = 0 ] || [ "$rc" = 1 ] || { echo "SCAN FAILED (exit $rc)"; exit "$rc"; }
echo "result written to $S/scan-result.json (run ids differ only if the label or config changes; timestamps will differ)"
