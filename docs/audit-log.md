# Audit log

English · [Español](audit-log.es.md) · [Security Center](security-center.md) · [Security policy](../SECURITY.md)

Admins open **Security** in the dashboard, next to **Access**, and read the audit log under **Activity log**. It is also available through the API.

## Who can read them

Only the owner and members with the `admin` role. API tokens can never carry the `admin` permission, so no `pat_...` token can read the audit log or the checks, whatever its scopes. A script must use `ADMIN_TOKEN` as a bearer token. That use counts as owner bearer use, so the `owner_bearer` check shows a warning for the next 30 days. Admin members read both in the dashboard. Other roles and tokens get HTTP 403, and the attempt is recorded as `access.denied`.

## What the audit log records

Pulso records every state-changing dashboard and API action that succeeds, plus the sign-in events and denied requests below. Reads aren't recorded, except exports of user data and of [issue diagnostics](issue-diagnostics.md). Each entry has:

| Field     | Contents                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`      | Time, in milliseconds since the Unix epoch                                                                                                                          |
| `actor`   | `kind` (`owner`, `member` or `token`), `id`, `name` (the member's email, the token's name or `Owner`) and `via` (`session` or `bearer`). `null` for failed sign-ins |
| `appId`   | The app the action touched, if any                                                                                                                                  |
| `action`  | One of the actions below                                                                                                                                            |
| `target`  | What the action touched: a member, a token, a flag key, an issue, an end user's pseudonym or the email tried in a failed sign-in                                    |
| `details` | Extra facts, such as a member's new role, a token's scopes and expiry or a flag's state                                                                             |
| `client`  | The client address the server saw. See [Client addresses](#client-addresses)                                                                                        |

| Action                                                            | Recorded when                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.login`                                                      | Someone signs in to the dashboard. `details.method` is `password` or `token` (`ADMIN_TOKEN`)                                                                                                                                                                                                      |
| `auth.login_failed`                                               | A sign-in fails. For password sign-ins the target is the email that was tried                                                                                                                                                                                                                     |
| `auth.logout`                                                     | Someone signs out                                                                                                                                                                                                                                                                                 |
| `auth.invite_accepted`                                            | A person accepts an invite and sets a password                                                                                                                                                                                                                                                    |
| `auth.password_changed`, `auth.password_failed`                   | A member changes their password, or gives a wrong current one                                                                                                                                                                                                                                     |
| `auth.sessions_closed`                                            | Someone signs out of their other sessions. `details.closed` counts them                                                                                                                                                                                                                           |
| `access.denied`                                                   | A signed-in member or valid token calls a route without the permission it needs (`reason: "permission"`) or an app outside its list (`reason: "app"`)                                                                                                                                             |
| `member.invite`, `member.update`, `member.reset`, `member.remove` | An admin invites, edits, sends a new invite to or removes a member                                                                                                                                                                                                                                |
| `token.create`, `token.revoke`                                    | An admin creates or revokes an API token                                                                                                                                                                                                                                                          |
| `app.create`, `app.update`, `app.rotate_key`, `app.delete`        | An app is created, renamed or given other [modules](modules.md) or a new RevenueCat signing secret, gets a new public key or is deleted                                                                                                                                                           |
| `privacy.update`                                                  | An app's scrubbing or retention settings change. `details.deleted` counts the rows deleted right away                                                                                                                                                                                             |
| `app.limits`                                                      | An app's ingest limit changes. `details.eventsPerMinute` is the new limit, `0` without one or `null` for the server default                                                                                                                                                                       |
| `user.export`, `user.erase`                                       | An end user's data is exported or erased                                                                                                                                                                                                                                                          |
| `flag.update`, `flag.delete`                                      | A feature flag is created, changed or deleted                                                                                                                                                                                                                                                     |
| `issue.update`, `feedback.update`                                 | An issue's or a feedback report's status changes                                                                                                                                                                                                                                                  |
| `issue.export`                                                    | Someone, or an agent through the [MCP server](mcp-tools.md), takes the diagnostic of an issue or the list of its occurrences. The target is the issue's ID, and nothing of its contents is kept                                                                                                   |
| `issue.fix.report`, `issue.fix.review`, `issue.fix.delete`        | Someone reports a [fix attempt](issue-fixes.md), corrects [its check](issue-verification.md) or deletes it. Details hold its ID, revision and which facts, not their values                                                                                                                       |
| `report.create`, `report.update`, `report.delete`                 | A saved report is created, changed or deleted                                                                                                                                                                                                                                                     |
| `cohort.create`, `cohort.update`, `cohort.delete`                 | A cohort is created, changed or deleted. Details hold the types of its conditions, never their values                                                                                                                                                                                             |
| `experiment.create`, `experiment.update`, `experiment.delete`     | An experiment is created, changed (also when it starts or stops) or deleted                                                                                                                                                                                                                       |
| `survey.create`, `survey.update`, `survey.delete`                 | A survey is created, changed or deleted. Details hold its name, status and number of questions, never its questions or answers                                                                                                                                                                    |
| `survey.start`, `survey.stop`                                     | A survey starts or stops being delivered to apps                                                                                                                                                                                                                                                  |
| `alert.create`, `alert.update`, `alert.delete`, `alert.test`      | An alert rule is created, changed or deleted, or someone sends a test notification to a destination                                                                                                                                                                                               |
| `alert.failed`                                                    | Pulso gives up on a notification. The target is the destination's ID, and details hold the number of attempts and the last error                                                                                                                                                                  |
| `digest.create`, `digest.update`, `digest.delete`, `digest.test`  | A scheduled digest is created, changed or deleted, or sent with "Send now". Details hold its name, frequency and destination IDs, never its numbers                                                                                                                                               |
| `sourcemap.upload`                                                | A source map is uploaded                                                                                                                                                                                                                                                                          |
| `debugfile.upload`, `debugfile.delete`                            | A debug file (R8 mapping, dSYM or ELF symbols) is uploaded or deleted                                                                                                                                                                                                                             |
| `ota.settings`                                                    | [Expo OTA updates](ota.md) are turned on or off, or get a certificate. Details hold its key ID                                                                                                                                                                                                    |
| `ota.publish`                                                     | Someone publishes an OTA update. The target is its ID, and details hold the channel, platforms and runtime versions, the percentage of a gradual one and the rollouts it ended                                                                                                                    |
| `ota.rollout`                                                     | A [gradual rollout](ota-rollouts.md) grows, is paused, resumed, completed or cancelled. The target is the update ID, and details hold the channel, platform, runtime version, status and percentage, before and after                                                                             |
| `ota.rollout.auto_pause`                                          | Pulso pauses a rollout by itself, as a [policy](ota-policies.md) allows. It has no actor. The target is the update ID, and details hold the metric, the recommendation and who approved the policy                                                                                                |
| `ota.policy.approve`, `ota.policy.revoke`                         | Somebody allows automatic pauses in a channel, or revokes them. The target is the channel, and details hold the revision                                                                                                                                                                          |
| `recommendation.settings`                                         | The thresholds of [release recommendations](release-recommendations.md) change. Details hold the ones that did, before and after                                                                                                                                                                  |
| `incident.create`, `incident.update`, `incident.delete`           | An incident outside the app is written down, changed or deleted. Details hold its title, dates and platform                                                                                                                                                                                       |
| `release.register`, `deployment.register`                         | CI registers a release or a deployment in the [release registry](release-registry.md), or adds files or platforms to one. The target is its ID, and details hold the commit and new files, or the release, environment and new platforms. A repeated request that changes nothing is not recorded |
| `release.delete`, `deployment.delete`                             | Someone deletes one from the registry. Details hold what it said                                                                                                                                                                                                                                  |

Pulso never records:

- Passwords, including the ones typed in failed sign-ins, `ADMIN_TOKEN`, API token secrets, session cookies or invite links.
- RevenueCat signing secrets. Changing one is recorded as `"signingSecret": "set"` or `"removed"`.
- End-user IDs. Exports and erasures record a pseudonym, `sha256:` followed by the first 16 hex characters of the ID's SHA-256 hash. It isn't salted, so anyone who knows an ID can compute its pseudonym and match it: the entry proves the request was handled without storing the ID itself.
- Requests without valid credentials (HTTP 401), requests that fail for other reasons, SDK traffic to `/v1` and RevenueCat webhooks.

Pulso keeps entries for 365 days and deletes older ones when the server starts and then every hour. This period isn't configurable and doesn't follow the apps' retention settings. Entries stay after their app is deleted or their member is removed, and there is no API to edit or delete them. Backups of the database contain the log too.

## Client addresses

The `client` field is the address of the TCP connection that reached Pulso. By default Pulso doesn't read `X-Forwarded-For`, because any client can forge it. Behind a reverse proxy, which the Docker deployment expects, every entry would then show the proxy's address or Docker's gateway, and all clients would share the per-client sign-in limit. Set `TRUST_PROXY=1` when exactly one reverse proxy sits in front of Pulso and appends the client address to `X-Forwarded-For`: Pulso then uses the last address in that header. Only enable it when clients cannot reach Pulso without going through that proxy, as with the default `127.0.0.1` port binding.

## Read the audit log with the API

`GET /api/audit` returns the newest entries first. Query parameters:

| Parameter | Meaning                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------------- |
| `limit`   | Entries per page, from 1 to 200. Default 50                                                                     |
| `before`  | The `next` value of the previous page. `next` is `null` on the last page                                        |
| `action`  | An exact action, such as `auth.login_failed`, or a category, such as `flag` for `flag.update` and `flag.delete` |
| `appId`   | Only entries for one app                                                                                        |
| `actorId` | Only entries by one member or token ID                                                                          |

```sh
export PULSO_URL="https://example.invalid"
export PULSO_ADMIN_TOKEN="$(cat secrets/admin_token)" # ADMIN_TOKEN. API tokens get HTTP 403

# Latest 50 entries
curl -fsS "$PULSO_URL/api/audit" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"

# Failed sign-ins, 100 per page. For the next page, add &before= with the "next" value of the response
curl -fsS "$PULSO_URL/api/audit?action=auth.login_failed&limit=100" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"

# Security Center checks
curl -fsS "$PULSO_URL/api/security" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"
```

A page looks like this:

```json
{
  "entries": [
    {
      "id": "Xq3v9TmL2kPa",
      "at": 1766140800000,
      "appId": "APP_ID",
      "actor": { "kind": "member", "id": "MEMBER_ID", "name": "ana@example.com", "via": "session" },
      "action": "flag.update",
      "target": "new_checkout",
      "details": { "type": "boolean", "enabled": true, "rules": 0, "rollout": null },
      "client": "203.0.113.7"
    }
  ],
  "next": 812
}
```
