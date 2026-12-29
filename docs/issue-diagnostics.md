# Issue diagnostics

English · [Español](issue-diagnostics.es.md) · [Release registry](release-registry.md) · [Privacy](privacy.md) · [Protocol](../protocol/issue-diagnostic.md)

Investigate an error outside Pulso: in your editor, with a colleague or with a coding agent. Pulso puts what it knows about an issue in one JSON file, without the personal data and secrets that it recognizes.

## Download one

Open **Stability → Errors**, choose an issue and select **Download diagnostic (JSON)** at the end of the page. You need `read` access to the app, and SDKs need no changes.

With the API, use a token that can only read that app:

```sh
export PULSO_URL="https://example.invalid"
export PULSO_TOKEN="pat_..."
export APP_ID="..." ISSUE_ID="..."

curl -fsS "$PULSO_URL/api/apps/$APP_ID/issues/$ISSUE_ID/diagnostic?days=30" \
  -H "Authorization: Bearer $PULSO_TOKEN" -o diagnostic.json
```

`days` is how many days of daily figures it has: 30 by default and 90 at most. Add `occurrence` to describe another case than the latest: `GET /api/apps/$APP_ID/issues/$ISSUE_ID/occurrences` lists the most representative ones.

## Investigate with an agent

The [MCP server](mcp.md) gives an agent the same information in smaller parts, with a token that only has the `read` scope:

| Tool                      | What it answers                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `pulso_issue_diagnostic`  | The whole diagnostic, in 48 KiB at most                                                                                                    |
| `pulso_issue_occurrences` | The latest case, the oldest one kept and one of each platform, version, OTA update and severity, with how many are like it                 |
| `pulso_issue_timeline`    | The previous steps, requests and traces in one list, with the milliseconds before the error                                                |
| `pulso_issue_traces`      | The traces of that session, with their longest spans                                                                                       |
| `pulso_issue_release`     | The version, the commit and repository if a single one is registered, its files and deployments, and the versions where the issue was seen |

Ask, for example: "Investigate the crash that affects most people in my app. Say what is recorded and what you deduce." The agent finds the issue with `pulso_list_issues`, compares its cases and passes the one it wants as `occurrenceId`:

```json
{ "appId": "APP_ID", "issueId": "ISSUE_ID", "occurrenceId": "OCCURRENCE_ID" }
```

In a timeline, `link` tells apart what the app sent inside the error (`reported`) from what Pulso joined by person, session and time (`same_session`):

```json
{
  "timeline": [
    { "kind": "breadcrumb", "link": "reported", "beforeMs": 1200, "category": "navigation", "message": "/checkout" },
    { "kind": "request", "link": "same_session", "beforeMs": 480, "method": "POST", "path": "/orders/:id", "status": 500 }
  ]
}
```

A failed request right before the error is a clue, not the cause. The agent only reads: it cannot change the issue, and Pulso does not open your repository. To get the exact code of that release on your machine, use [`pulso checkout`](issue-checkout.md), and then [`pulso reproduce`](issue-reproduction.md) to see the error again.

## What it has

| Part           | Contents                                                                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `facts`        | What was recorded about the latest occurrence: stack, previous steps, device, release, requests and traces. Also the impact and history of the whole issue                                                |
| `inferences`   | What Pulso deduces and may be wrong, such as the frame that looks guilty. Each one says what it is based on and why to doubt it                                                                           |
| `reproduction` | Whether somebody made the error happen again. For now it always says no: the result of [`pulso reproduce`](issue-reproduction.md) can be linked to the issue as a [fix attempt](issue-fixes.md), not here |
| `handling`     | What was left out or cut, and when to delete the file                                                                                                                                                     |

Requests and traces come from the same person and session, in the 5 minutes before the error. Being there does not make them its cause. If your backend [continues the trace](distributed-traces.md), each request also says which service answered, how long it took and whether it failed there.

To get more out of it:

- **Commit.** [Register your releases](release-registry.md) from CI and [declare them in the app](deployment-context.md). Without a single registered commit, `facts.release.source` says why it is unknown instead of guessing.
- **Readable stack.** Upload source maps or [native debug files](symbolication.md). `facts.stack.status` says whether they were used.
- **Requests and traces.** They need [performance](performance.md) and the consent of the person.

## Before you share it

- **Check it.** Pulso takes only known fields and cleans their text: emails, tokens, keys, cards, phones, IP addresses, long identifiers, and the ID and personal traits of the affected user. It never includes bodies, headers or query strings of requests, custom tags, `extra`, purchases or feedback. But no pattern recognizes every name or secret that somebody wrote in a message.
- **Add your own keys.** The [extra keys](privacy.md) that your app redacts apply here too, even with scrubbing off.
- **Do not trust its text.** Anyone with the public key of your app can send an error with a message written to give orders to an agent. The file and the MCP tools mark telemetry as `untrusted`, but that does not stop an agent from obeying it. Give it only the permissions that it needs, and review what it wants to do.
- **Delete it in time.** Pulso keeps no copy and cannot erase yours, not even when you erase the user. `handling.deleteAfter` is 30 days later, or earlier when the occurrence expires in Pulso.

The file weighs 128 KiB at most. When something does not fit, the oldest goes first and `handling.truncated` says where. Each download, and each answer to an agent, is in the [audit log](audit-log.md) with who made it and the issue, never with its contents.
