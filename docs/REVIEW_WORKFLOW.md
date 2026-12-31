# Review queue: managing the decision, not just detecting the change

A new field in an API response is *drift*: the policy has no opinion on it yet. FieldFence never calls drift a vulnerability. The **Review**
page (dashboard → *Review queue*) is where a person gives the policy that opinion, and the decision is kept.

| Click | Meaning | Effect on the next agent run (`--apply-reviews`) |
|---|---|---|
| **Allow** | the role may see this field | added to that role's `allow`; the field stops showing up as drift |
| **Block** | the role must not see this field | added to `deny`; if the API returns it, it is a **CONFIRMED_BOPLA** and the agent exits `1` (CI goes red) |
| **Waive** | accepted for now (optional expiry ≤ 1 year) | no policy change; the item leaves the queue until the waiver expires, then returns |

Every decision stores **who** (taken from the signed-in session, never from the request), **what**, **when**, **why** (required for Block and Waive)
and the finding it answered. The table is append-only (a database trigger refuses UPDATE; the newest row per field is the current decision), so the
history log is a record, not a setting.

## How a decision reaches the engine
The backend never edits the policy and never decides anything about a response. It publishes the reviewers' decisions; the **agent** applies them
to its policy file and the frozen engine does the comparison.
* **Live:** `fieldfence-agent run --submit --apply-reviews` fetches `GET /api/agent/v1/policy-overrides` first. If that fetch fails the agent
  **exits 3** ("not running with a stale policy"); it never silently runs on the old policy.
* **Policy as code (CI):** *Export decisions* on the Review page (or `GET /api/v1/reviews/export`) gives a JSON file; commit it and pass
  `--policy-overrides fieldfence.overrides.json`. No backend is needed at check time.
* `policy_fingerprint` in a run covers the *effective* policy (file + reviews), so a run records which decisions it was judged against.

## Guard rails (tested)
* Only dashboard users can decide; an agent token cannot, and a dashboard session is not an agent credential.
* A decision names a drift **finding id**, so a reviewer can only decide about a field the engine actually saw. Confirmed breaches (class
  `CONFIRMED_*`) are `409 NOT_REVIEWABLE`: you fix the API, you do not waive a breach here.
* Decisions can only **refine existing policy keys** (`identity|path`); they cannot create rules for endpoints nobody configured, and `*` is refused.
* No LLM is involved in any of this. The classification is the frozen engine's.

## Limits
* Custom `policy_key` values are supported: the agent includes the key in a result only when it differs from the default `identity|path`, and the queue, the decision history and the exported overrides all use that real key. Endpoints that share one key share one queue row. (A path the policy syntax cannot express, for example a space in a key, is still refused with 422.)
* A drift path that the policy syntax cannot express (e.g. a key containing a space) is refused with `422 UNSUPPORTED_PROPERTY`; edit the policy file for those.
* An empty array has no children to judge; by the frozen container rule it can only surface as a *review notice*, never as a confirmed breach (see ACCURACY.md).
* Reviews are applied only for live runs (`mode=run`); benchmark data never enters the queue.
