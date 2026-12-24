# CI gate: fail the pull request when a blocked field appears

`.github/actions/fieldfence/action.yml` is a composite GitHub Action. It runs `fieldfence-agent run` against the API started by your workflow and
**fails the job when the agent exits non-zero**: `1` (finding, including a BLOCKED field), `2`/`3` (config / could not check reliably). A check that
could not run is a failure, never a pass.

```yaml
- uses: ./.github/actions/fieldfence
  with:
    config: ci/agent.config.json
    policy-overrides: ci/fieldfence.overrides.json   # exported Allow/Block decisions, committed with the code
    fail-on-drift: 'false'                           # 'true' also fails on NEW fields nobody has reviewed yet
```

`.github/workflows/fieldfence.yml` is a complete, self-contained example for this repository (starts the demo API with throw-away random tokens,
needs no secrets). To protect your own API, replace the "Start the API under test" step and point `config` at your own config; keep the tokens in
repository secrets and reference them by env-var name only.

## Rehearsal (what you can show and what it proves)
`npm run ci:demo` runs the **same agent command** twice against the demo API: on "main" (clean → exit 0, green), then on a "PR" whose serializer
change returns `grade_explanation` to a student, which a reviewer has blocked (→ exit 1, red). It takes about 2 seconds. The ✔/✘ lines are printed by the
script from the agent's exit code; the `CONFIRMED_BOPLA ... BREACH: grade_explanation` line is the agent's own output.

**Status:** A **push-triggered** GitHub Actions run passed on Run 3 ([`51520673367`](https://github.com/lalith-h-15/fieldfence-demo/actions/runs/51520673367), commit `56fbcf573ec8262b10b7fda0248456e1641b8e5e`, `2026-12-24`). Earlier push runs (#1 on `2789fe5` and #2 on `f1d464e`) failed. A **pull request (`pull_request`) run has not been verified** — no PR-triggered run exists in Actions history. No screen recording exists; `npm run ci:demo` is the thing to record (a 30-second clip is ~2 s of run time plus your narration) and a real PR run should be recorded on GitHub before presenting PR gating as verified.
