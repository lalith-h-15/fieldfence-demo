# `fieldfence-agent init`: draft the policy from the API itself

```bash
fieldfence-agent init --base-url http://127.0.0.1:4100 \
  --identity student=TOKEN_STUDENT --identity faculty=TOKEN_FACULTY --identity admin=TOKEN_ADMIN \
  --path /api/students/101 --path /api/students/101/marks --out-dir fieldfence-draft
```
It calls every path as every role (GET only; the same hardened HTTP client as `run`), and writes `agent.config.json` + `policy.json` into a **new** directory
(it refuses to overwrite). Put the least-privileged role first. Tokens are read from the named environment variables; **no token value is ever written**.

**Observation is not authorization.** The draft only says what each role *received today*:
* a field every role receives → `allow`;
* a field only some roles receive → **not** allowed for those roles. It surfaces as drift in the Review queue and is listed under `_draft.needs_review`;
* a field other roles receive but this role does not → `deny`;
* a path only one role can read → everything allowed, with a loud warning (nothing to compare against).

So `init` cannot know that a field *every* role receives is sensitive (Juice Shop's `lastLoginIp` is such a field: see trials/juice-shop). Read the draft, delete
what should not be there, add `deny` rules, then commit it. No LLM and no field-name guessing is used.
Remove the `_draft` block when you have reviewed the file.

## Sensitive-looking names (flag only)

After drafting, `init` checks the fields it drafted as **allowed** for credential- or identifier-looking words (`token`, `secret`, `password`, `ssn`, `otp`, `ip`, `api key`, …, matched as whole words, so `lastLoginIp` and `deluxeToken` match and `zip` does not). A match produces a warning and an entry under `_draft.sensitive_allowed`; the Review queue shows a "sensitive-looking name" badge on such fields.

This **never changes a decision**: allow/deny still come only from what each role actually received. It exists for the case a diff cannot show, a secret that *every* role receives. A name list is a weak signal (it misses unusual names and flags harmless ones); treat it as a prompt to look.
