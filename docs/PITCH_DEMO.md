# Pitch demo script (3 minutes)

**0:00 The page hides it, the network shows it.** `npm run demo:setup && npm run demo:start`. Open `http://127.0.0.1:4100/portal`, paste the student token
(`TARGET_TOKEN_S101` in `packages/target-api/.env`), press *Load my marks*: the left panel shows two courses and scores; the right panel shows the same response with nothing highlighted.
In another terminal: `npm run demo:agent -- drift` (this applies the one-line serializer change, restarts the target and runs the agent). Reload the portal and press the button again: **the left panel is identical, the right panel now highlights `grade_explanation`**. "The page hides it. The network tab still shows it."

**0:45 It is caught.** The agent output from the step above already says `DRIFT: grade_explanation` (exit 0): a new field to review, never called a vulnerability. Open the dashboard's **Review queue**.

**1:15 Decide.** Click *Review* on `grade_explanation`, choose **Block**, give a reason, record. History shows who/what/when/why.

**1:45 The build fails, then recovers.** `npm run ci:demo` (or the real PR run) prints four steps: green on main, **red** on the PR that returns the blocked field, **green** after the developer removes it, and **green** again if the reviewer instead decides Allow. This is the whole loop in 30 seconds.

**2:15 The numbers, honestly.** "20 planted leaks: 19 confirmed breaches and 1 sent to review, 0 false confirmed alarms across 36 benign checks. A strict hand-written per-role schema catches the same leaks; default schemas catch none. What we add is the derived policy, the review queue and the gate." (docs/COMPARISON.md) and
"One real third-party API (OWASP Juice Shop, local): 31 checks as 3 roles; 4 field leaks, 4 object-ownership failures, 4 review notices." See ACCURACY.md and trials/juice-shop/README.md for the limits.

Always restore the demo API afterwards: `npm run demo:agent -- fix`.

## If something fails on stage
- Portal or target will not start: run `npm run ci:demo`, which starts its own target and needs nothing else.
- Network or machine problem: play the recorded clip (see docs/REAL_PR_RECORDING.md for what to record).
- Never disable authentication to make a demo work.
