# HTTP API

All bodies are JSON. Errors always look like `{ "error": { "code": "...", "message": "...", "details": [...]? } }`; messages never
contain stack traces, file paths or secrets. Two completely separate credential types exist:

| Surface | Credential | Used by |
|---|---|---|
| `/api/agent/v1/*` | `Authorization: Bearer ffa.<agent_id>.<secret>` | agents (CLI) |
| `/api/v1/*` | HttpOnly `SameSite=Strict` session cookie (+ `x-fieldfence-csrf: 1` on POST) | the dashboard |

An agent token is rejected on `/api/v1/*` and a dashboard cookie is rejected on `/api/agent/v1/*` (covered by tests).

## Agent API

### `GET /api/agent/v1/ping` → `200 { ok, agent: { id, name } }`
Connectivity/credential check. Updates the agent's `last_seen_at`.

### `POST /api/agent/v1/runs` → `201` new · `200` duplicate
Body: a `RunSubmission` (see `packages/contract`, strict Zod schema: unknown fields — including any response body — are rejected).
Headers: `Content-Type: application/json`; `Idempotency-Key: <run_id>` (optional; if present it must equal `run.run_id`).
Limit: 5 MiB. Rate limit: 120 submissions/agent/minute.

Response: `{ run_id, duplicate, executions, findings, event_seq }`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `INVALID_JSON` / `INVALID_PAYLOAD` / `EMPTY_BODY` / `IDEMPOTENCY_KEY_MISMATCH` | malformed; `details` lists schema issues |
| 401 | `INVALID_TOKEN` | missing / malformed / unknown / wrong secret / revoked (identical body for all) |
| 409 | `RUN_ID_CONFLICT` / `EXECUTION_ID_CONFLICT` | same `run_id` with different content, or owned by another agent — never overwritten |
| 413 | `PAYLOAD_TOO_LARGE` | > 5 MiB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | not `application/json` |
| 422 | `INCONSISTENT_RESULT` | a claimed decision contradicts the frozen rules (see CLASSIFICATION.md §4) |
| 429 | `RATE_LIMITED` | too many failed auths or submissions |

**Idempotency.** `run_id` is deterministic (`H(config, label)`). Same agent + same canonical content (key order/whitespace do not
matter) ⇒ `200 duplicate:true`, no new rows, no new events. Anything else with an existing `run_id` ⇒ `409`. Ingest is one SQLite
transaction (run, executions, findings, evidence **and** events), so a failure leaves nothing behind.
The agent's identity comes only from the token; the payload has no agent field to spoof.

### `GET /api/agent/v1/policy-overrides` → `200` (agent token; `Cache-Control: no-store`)
`{revision:1, generated_at, decision_count, rules:{"<identity>|<path>":{allow:[…], deny:[…]}}}`. Only current ALLOW/BLOCK decisions; no reviewer names or notes. The agent applies
these to its own policy (`--apply-reviews`); failure to fetch makes the agent exit 3.

## Dashboard API (`/api/v1`)

`mode` (all read endpoints): `run` (default, live runs) · `benchmark` · `all`.

| Method & path | Notes |
|---|---|
| `POST /auth/login` `{username,password}` | `200 {user}` + cookie · `401` identical for unknown user / wrong password · `429` after 5 failures/user or 30/IP per 15 min |
| `POST /auth/logout` | invalidates the session server-side |
| `GET /auth/me` | `200 {user}` / `401` |
| `GET /overview?mode=` | totals, verdict counts, active vs all-time findings, agents online, recent runs, targets, `event_seq` |
| `GET /findings` | filters: `status=active\|resolved`, `class`, `category`, `severity`, `identity`, `agent_id`, `execution_id`, `q`, `view=latest\|all`, `sort`, `dir`, `limit` (≤200), `offset` → `{items,total}` |
| `GET /findings/:id` | detail + evidence (fingerprint + shape only) |
| `GET /executions` | filters: `verdict`, `identity`, `agent_id`, `run_id`, `q`, `sort`, `dir`, `limit`, `offset` → `{items,total}` |
| `GET /executions/:id` | detail incl. stored result and its findings |
| `GET /runs`, `GET /targets`, `GET /agents` | `{items}`; target health is derived from the latest run only |
| `POST /agents` `{name}` | creates an agent; **the token is returned once** (`201 {agent, token, notice}`) |
| `POST /agents/:id/revoke` | `200` · `404` if not an active agent |
| `GET /reviews` | review queue: `{items, counts, history}`; items are active UNREVIEWED_DRIFT findings of live runs with `status` PENDING / ALLOWED / BLOCKED / WAIVED |
| `POST /reviews` `{finding_id, decision: ALLOW\|BLOCK\|WAIVE, note?, expires_at?}` | `201 {decision}`; reviewer = signed-in user (a `reviewer` in the body is ignored). `400` invalid / `NOTE_REQUIRED` (BLOCK, WAIVE need 3+ chars) · `404` · `409 NOT_REVIEWABLE` (breaches) · `422 UNSUPPORTED_PROPERTY` |
| `GET /reviews/history` | append-only decision log, newest first: `limit`, `offset`, filters |
| `GET /reviews/export` | current ALLOW/BLOCK decisions as policy additions (same document the agent reads) |
| `GET /system` | version, bind address, schema version, row counts, SSE stats, redacted config, warnings |
| `GET /events` | SSE stream (below) |

"Active" finding = the most recent execution of the same check (agent + execution key) is the one that produced it. Fixing a leak and
re-running turns the finding *resolved* (history is kept).

## SSE: `GET /api/v1/events`

Session required. `Content-Type: text/event-stream`. Every event has an `id:` equal to its database sequence number (strictly
increasing, never reused). The database is the source of truth: each connection holds only a cursor; delivery and replay are the same query.

* First connect (no `Last-Event-ID`): `event: hello` `{current_seq}` — load state over REST, then follow live.
* Reconnect with `Last-Event-ID` (automatic in `EventSource`) or `?lastEventId=`: every missed event is replayed in order.
* Cursor ahead of the database (it was reset) or older than the retained window: `event: reset` `{reason,current_seq}` — re-read over REST.
* Types: `run.ingested`, `finding.created` (≤100 per run), `agent.created`, `agent.revoked`. Payloads carry classes/paths/counts only — never evidence values or tokens.
* A comment `: ping` every 15 s; streams of logged-out/expired sessions are closed on the next heartbeat; slow clients are dropped after 10 s of back-pressure; `503 TOO_MANY_STREAMS` beyond `FIELDFENCE_MAX_SSE_CLIENTS`.
* Agents cannot publish: events are written only by the server, inside the ingest transaction, after the submission was validated.
