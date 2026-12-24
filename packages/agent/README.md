# @fieldfence/agent: the CLI

Makes real authenticated `GET` requests, hands every response to the frozen Revision 2.3.5 engine, and emits a
minimal, redacted, schema-validated result. It never decides anything itself: BOPLA decisions come from the engine.

    # one run against the demo API
    npx tsx packages/agent/src/cli.ts run --config demo/agent.config.json \
        --target-env-file packages/target-api/.env --run-label my-run --out run.json

    # replay the frozen manifest (62 executions) against two benchmark-mode targets
    npm run bench -w @fieldfence/target-api          # v1 :4101, v2 :4102
    npx tsx packages/agent/src/cli.ts benchmark --target-v1 http://127.0.0.1:4101 --target-v2 http://127.0.0.1:4102 \
        --target-env-file packages/target-api/.env

Exit codes: `0` clean | `1` finding | `2` usage/config error (no request made) | `3` operational error, result incomplete | `4` submission failed.
Drift alone exits 0 unless `--fail-on-drift`. Requests that fail are never reported as clean.

Secrets: target tokens come from env vars *named* in the config (never literal values). The backend agent token
(`FIELDFENCE_AGENT_TOKEN`) is a separate secret and is only ever sent to the backend. Evidence uses
`FIELDFENCE_EVIDENCE_KEY` (>= 32 chars) for HMAC fingerprints; without it an ephemeral key is used and fingerprints are
not comparable across runs. Complete response bodies are never written or uploaded.

IDs: `run_id = H(config, --run-label)`, `execution_id = H(run_id, execution_key)`. Same config + label => identical ids.

Mutation testing: `npm run mutation -w @fieldfence/agent` (applies 34 one-line faults — 33 non-equivalent + 1 documented equivalent redundant 5xx branch — and requires the tests to fail; restores files).
