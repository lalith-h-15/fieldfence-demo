# Two-computer demo

Roles. **Computer B** runs the backend + dashboard (and shows the screen to the audience). **Computer A** runs the target API and the agent
("the developer's laptop that ships a change"). They must be on the same network and able to reach each other on TCP 4200 (B) —
A never needs to accept connections from B.

> **Verification status.** This was exercised with *separate processes bound to a non-loopback address on one machine*
> (`packages/e2e/test/network.test.ts`): explicit bind, loopback refused when bound to the LAN IP, agent submitting over that address,
> CORS allow-list, CSRF, auth on every route, SSE over the address. **It has not been run on two physical computers**, so Wi-Fi
> client isolation, OS firewalls, VPNs and captive portals are untested. Do the rehearsal below before the demo.

## 0. Both computers
```
git clone <repo> && cd fieldfence      # or copy the folder
npm install
```
Node ≥ 22.5 (the backend uses built-in `node:sqlite`).

## 1. Computer B (backend + dashboard)
```
node scripts/demo.mjs setup --host 0.0.0.0        # or --host <B's LAN IP> (preferred: binds only that interface)
```
Prints the dashboard password once and creates a local demo agent you can ignore. Find B's IP (`ipconfig` / `ip addr`), e.g. `192.168.1.20`.
Allow the port in the OS firewall **for computer A's address only**:
* Windows (admin PowerShell): `New-NetFirewallRule -DisplayName "FieldFence 4200" -Direction Inbound -Protocol TCP -LocalPort 4200 -RemoteAddress 192.168.1.30 -Action Allow`
* Linux (ufw): `sudo ufw allow from 192.168.1.30 to any port 4200 proto tcp`
* macOS: allow incoming connections for `node` when prompted, or use `pf`.

Start it and open `http://192.168.1.20:4200/console/` on B (sign in as `admin`; the root `/` is the public site):
```
node scripts/demo.mjs backend
```
On the **Agents & targets** page create an agent named e.g. `laptop-a`. **Copy the token now — it is shown once.**

## 2. Computer A (target + agent)
```
FIELDFENCE_AGENT_TOKEN='ffa.…' node scripts/demo.mjs setup-agent --backend http://192.168.1.20:4200
node scripts/demo.mjs target            # terminal 1: target API on :4100 (auto-restarts when serializer.ts changes)
node scripts/demo.mjs agent clean       # terminal 2
```
(Windows PowerShell: `$env:FIELDFENCE_AGENT_TOKEN='ffa.…'; node scripts/demo.mjs setup-agent --backend http://192.168.1.20:4200`.)
Connectivity check from A: `curl http://192.168.1.20:4200/healthz` → `{"status":"ok",…}`.

## 3. The demo script
| Step | Command on A | What B's dashboard shows (live, no refresh) |
|---|---|---|
| 1 clean | `node scripts/demo.mjs agent clean` | run appears, 13 pass, 0 findings, target *Reachable* |
| 2 developer adds `risk_flag` | `node scripts/demo.mjs agent breach` | **Confirmed BOPLA** finding for `s101` on `/api/students/101`; faculty/admin stay PASS (allowed role) |
| 3 fix | `node scripts/demo.mjs agent fix` | finding turns *Resolved* |
| 4 developer adds `grade_explanation` | `node scripts/demo.mjs agent drift` | **Unreviewed drift** (amber, "not a confirmed vulnerability"); CLI exits 0 |
| reset | `node scripts/demo.mjs reset` (on A resets the serializer; on B also empties the DB) | |

Disconnect drill: stop the backend on B mid-demo → the dashboard shows *Reconnecting…*; start it again → it re-syncs by itself. If the agent
submits while B is down it exits 4; re-running with the same `--run-label` submits it later (idempotent).

## 4. Rehearsal checklist (do this once on the real machines)
1. `curl http://<B>:4200/healthz` from A works; from a third device it does not (firewall) — or you accept that it does.
2. Create the agent token, run `agent clean`, see it on B within a second.
3. Run `breach`, `fix`, `drift`.
4. Stop/start the backend; confirm the dashboard recovers.
5. Revoke the agent on B; confirm `agent clean` on A now exits 4 with an authentication failure. Create a new agent for the real demo.

## 5. Safety notes
Authentication stays on. Traffic is plain HTTP: use a private network or a tunnel (Tailscale, `ssh -L 4200:127.0.0.1:4200 user@B`, or a TLS reverse proxy — then set `FIELDFENCE_COOKIE_SECURE=true`, `FIELDFENCE_TRUST_PROXY=true`).
Revoke the demo agent afterwards and delete `.demo/agent.env` on A.
