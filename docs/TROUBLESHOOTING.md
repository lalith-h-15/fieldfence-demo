# Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `node:sqlite` error / "No such built-in module" | Node < 22.5. Install Node 22.5+ (24 recommended). An `ExperimentalWarning: SQLite` line on Node 22 is expected and harmless. |
| `npm run demo:setup` says it cannot create the agent | The backend `.env` has an invalid value; run `node packages/backend/src/server.ts` via `npm run demo:backend` to see the config error (it names the variable). |
| Backend exits immediately with `Invalid configuration: FIELDFENCE_…` | Fix that variable (see `packages/backend/.env.example`). Wildcard origins, passwords < 12 chars or well-known passwords are refused on purpose. |
| Dashboard login always fails | The password in `packages/backend/.env` only creates the user the *first* time. Reset it: `FIELDFENCE_ADMIN_PASSWORD='new-long-password' npm run admin -w @fieldfence/backend -- set-password`. 5 failures lock the username for 15 min (429). |
| Dashboard shows **Backend unreachable** | Backend not running or wrong URL/port. `curl http://<host>:4200/healthz`. |
| Dashboard shows **Reconnecting…** / banner | The live stream dropped (backend restarted, laptop slept, Wi-Fi). It reconnects by itself and re-reads all data; nothing is lost because events are stored in the database. If it stays offline, check the backend. |
| Dashboard works on B but not from another device | Backend is bound to 127.0.0.1 (default). Set `FIELDFENCE_HOST` to the LAN IP or `0.0.0.0` in `packages/backend/.env`, restart, open the firewall port. |
| Cross-origin dev server (`npm run dev -w @fieldfence/dashboard`) gets CORS/401 errors | Use the built-in proxy (default) or add the dev origin to `FIELDFENCE_ALLOWED_ORIGINS` and use the same hostname consistently (cookies are per-host). |
| Agent exit **4** `SUBMISSION FAILED (UNAVAILABLE)` | Backend unreachable (after 4 retries). Re-run with the **same** `--run-label` later: identical content is idempotent. |
| Agent exit **4** `(AUTH…)` | Token wrong or revoked. Create a new agent on the dashboard; update `FIELDFENCE_AGENT_TOKEN`. |
| Agent exit **4** with HTTP 409 `RUN_ID_CONFLICT` | You reused a `--run-label` with different content. Use a new label. |
| Agent exit **4** with HTTP 422 `INCONSISTENT_RESULT` | The backend re-derived a decision and disagreed (version skew or a modified agent). Update both sides to the same commit; `details` names the exact mismatch. |
| Agent exit **3**, `CONNECTION_REFUSED` on every endpoint | Target API is not running / wrong `FIELDFENCE_TARGET_URL`. The dashboard shows the target *Unreachable*. These are not findings. |
| Agent exit **2** | Usage/config error before any request: read the message (missing env var, token < 16 chars, backend on the same origin as the target, …). |
| `breach` demo shows no finding | The target API did not restart after `serializer.ts` changed. Run the target through `npm run demo:target` (it watches the file) or restart it manually. |
| `drift` shows nothing | `grade_explanation` is only added to the *student* marks view; make sure `agent drift` ran after the target restarted (it waits 3.5 s). |
| Dashboard looks stale after `npm run demo:reset` | Reset deletes the data underneath running pages. Restart the backend or reload the page. |
| Port already in use | Another instance is running: `fuser -k 4200/tcp` (Linux/mac) or `netstat -ano \| findstr 4200` (Windows). |
| Tests hang | Run suites one at a time (`--test-concurrency=1` is already set); make sure no `tsx` processes from a previous run are alive (`pkill -f tsx`). |
