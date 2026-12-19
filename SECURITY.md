# Security policy

English · [Español](SECURITY.es.md)

## Report a vulnerability

Report vulnerabilities privately through [GitHub's private vulnerability reporting](https://github.com/Vdymir/pulso/security/advisories/new). Don't open a public issue, pull request or discussion about a vulnerability.

Include:

- The affected component: server, dashboard, an SDK, the MCP server or the CLI.
- The version or commit you tested.
- Steps to reproduce the problem, or a proof of concept.
- The impact: what an attacker can read, change or run.

The maintainer replies in the private advisory, shares progress there and publishes the advisory once a fix is available. Reporters are credited in the advisory unless they ask not to be.

## Supported versions

Pulso is in early development. Security fixes go to the latest commit on `main`. Older commits and forks don't receive fixes.

## Scope

Examples of issues to report:

- Access to `/api` or the dashboard without a valid credential: the admin token, a member session or an API token (`pat_...`).
- A member or API token that reaches an app outside its list, or does more than its role or scopes allow, such as a `viewer` member or a `read` token changing data, or any API token managing members or tokens.
- A way around sign-in throttling, session expiry or invite expiry.
- A public key (`pk_...`) that can do more than send data and read flags, or that reaches another app's data.
- A RevenueCat webhook accepted without a valid authorization header or signature.
- A password, token, session cookie, invite link or webhook secret written to the audit log, or a change made through `/api` that the audit log doesn't record.
- Injection through event data, feedback or source maps, such as SQL injection or script injection in the dashboard.
- An SDK that sends data after the user withdraws consent, or that sends the admin token or an API token.

Out of scope:

- Public keys appearing in app binaries. They're designed to be public.
- Problems in a deployment's own configuration, such as a weak `ADMIN_TOKEN`, an API token with more scopes than it needs or a server exposed without TLS.
- Reports from automated scanners without a demonstrated impact.

## Secure deployment

- Generate a long random `ADMIN_TOKEN`, for example with `openssl rand -hex 32`, and never embed it in an app. Use it only to set Pulso up and as break-glass access. Rotate it if it leaks: every dashboard session opened with it ends.
- Invite your team as members under **Access** with the smallest role and the fewest apps they need, instead of sharing `ADMIN_TOKEN`.
- Give the MCP server, the CLI and CI their own API tokens with only the scopes they need, such as `read` for the MCP server and `sourcemaps` for source map uploads, limited to the apps they use. Revoke tokens you no longer use. Never put an API token in an app.
- Serve Pulso over HTTPS and set `PUBLIC_URL=https://…`, or forward `X-Forwarded-Proto: https` from your proxy, so session cookies are marked `Secure`.
- Enable RevenueCat webhook signing and save the signing secret in Pulso.
- Rotate an app's public key in **Settings** if it is abused.
- Keep server-side scrubbing on and choose retention periods in each app's **Privacy** section. Give your backups a retention period too: they keep data deleted after they were made. See [Privacy and data protection](docs/privacy.md).
- Open **Security** in the dashboard regularly. Fix the recommendations it shows and review the activity log for failed sign-ins and denied requests. See [Audit log and Security Center](#audit-log-and-security-center).

## Audit log and Security Center

Admins open **Security** in the dashboard, next to **Access**. It has two parts: **Recommendations**, from the Security Center checks, and **Activity log**, from the audit log. Both are also available through the API.

### Who can read them

Only the owner and members with the `admin` role. API tokens can never carry the `admin` permission, so no `pat_...` token can read the audit log or the checks, whatever its scopes. A script must use `ADMIN_TOKEN` as a bearer token. That use counts as owner bearer use, so the `owner_bearer` check shows a warning for the next 30 days. Admin members read both in the dashboard. Other roles and tokens get HTTP 403, and the attempt is recorded as `access.denied`.

### What the audit log records

Pulso records every state-changing dashboard and API action that succeeds, plus the sign-in events and denied requests below. Reads aren't recorded, except user data exports. Each entry has:

| Field     | Contents                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`      | Time, in milliseconds since the Unix epoch                                                                                                                          |
| `actor`   | `kind` (`owner`, `member` or `token`), `id`, `name` (the member's email, the token's name or `Owner`) and `via` (`session` or `bearer`). `null` for failed sign-ins |
| `appId`   | The app the action touched, if any                                                                                                                                  |
| `action`  | One of the actions below                                                                                                                                            |
| `target`  | What the action touched: a member, a token, a flag key, an issue, an end user's pseudonym or the email tried in a failed sign-in                                    |
| `details` | Extra facts, such as a member's new role, a token's scopes and expiry or a flag's state                                                                             |
| `client`  | The client address the server saw. See [Client addresses](#client-addresses)                                                                                        |

| Action                                                            | Recorded when                                                                                                                                         |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.login`                                                      | Someone signs in to the dashboard. `details.method` is `password` or `token` (`ADMIN_TOKEN`)                                                          |
| `auth.login_failed`                                               | A sign-in fails. For password sign-ins the target is the email that was tried                                                                         |
| `auth.logout`                                                     | Someone signs out                                                                                                                                     |
| `auth.invite_accepted`                                            | A person accepts an invite and sets a password                                                                                                        |
| `access.denied`                                                   | A signed-in member or valid token calls a route without the permission it needs (`reason: "permission"`) or an app outside its list (`reason: "app"`) |
| `member.invite`, `member.update`, `member.reset`, `member.remove` | An admin invites, edits, sends a new invite to or removes a member                                                                                    |
| `token.create`, `token.revoke`                                    | An admin creates or revokes an API token                                                                                                              |
| `app.create`, `app.update`, `app.rotate_key`, `app.delete`        | An app is created, renamed or given a new RevenueCat signing secret, gets a new public key or is deleted                                              |
| `privacy.update`                                                  | An app's scrubbing or retention settings change. `details.deleted` counts the rows deleted right away                                                 |
| `user.export`, `user.erase`                                       | An end user's data is exported or erased                                                                                                              |
| `flag.update`, `flag.delete`                                      | A feature flag is created, changed or deleted                                                                                                         |
| `issue.update`, `feedback.update`                                 | An issue's or a feedback report's status changes                                                                                                      |
| `sourcemap.upload`                                                | A source map is uploaded                                                                                                                              |

Pulso never records:

- Passwords, including the ones typed in failed sign-ins, `ADMIN_TOKEN`, API token secrets, session cookies or invite links.
- RevenueCat signing secrets. Changing one is recorded as `"signingSecret": "set"` or `"removed"`.
- End-user IDs. Exports and erasures record a pseudonym, `sha256:` followed by the first 16 hex characters of the ID's SHA-256 hash. It isn't salted, so anyone who knows an ID can compute its pseudonym and match it: the entry proves the request was handled without storing the ID itself.
- Requests without valid credentials (HTTP 401), requests that fail for other reasons, SDK traffic to `/v1` and RevenueCat webhooks.

Pulso keeps entries for 365 days and deletes older ones when the server starts and then every hour. This period isn't configurable and doesn't follow the apps' retention settings. Entries stay after their app is deleted or their member is removed, and there is no API to edit or delete them. Backups of the database contain the log too.

### Client addresses

The `client` field is the address of the TCP connection that reached Pulso. By default Pulso doesn't read `X-Forwarded-For`, because any client can forge it. Behind a reverse proxy, which the Docker deployment expects, every entry would then show the proxy's address or Docker's gateway, and all clients would share the per-client sign-in limit. Set `TRUST_PROXY=1` when exactly one reverse proxy sits in front of Pulso and appends the client address to `X-Forwarded-For`: Pulso then uses the last address in that header. Only enable it when clients cannot reach Pulso without going through that proxy, as with the default `127.0.0.1` port binding.

### Read the audit log with the API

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

### Security Center checks

`GET /api/security` returns `checkedAt` and a list of checks, most severe first. Each check has an `id`, a `level` and, when it counts something, a `count`, the affected `apps` and extra `data`. Levels are `risk` (fix it now), `warn` (fix it soon), `info` (worth a look) and `ok`.

| Check                  | Looks for                                                                                | Levels                               | How to fix it                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `https`                | Whether `PUBLIC_URL` starts with `https:`                                                | `risk`, or `info` on `localhost`     | Serve Pulso over HTTPS and set `PUBLIC_URL=https://…`. The check reads only `PUBLIC_URL`, not `X-Forwarded-Proto`                                                                          |
| `admin_token`          | A temporary `ADMIN_TOKEN`, or one shorter than 32 characters                             | `risk` if temporary, `warn` if short | Set `ADMIN_TOKEN` or `ADMIN_TOKEN_FILE` to a long random value, such as the output of `openssl rand -hex 32`                                                                               |
| `owner_bearer`         | `ADMIN_TOKEN` used as a bearer token in the last 30 days. Dashboard sign-ins don't count | `warn`                               | Give each tool its own API token with the scopes it needs. The warning clears 30 days after the last bearer use                                                                            |
| `team_accounts`        | No member has accepted an invite, so everyone shares `ADMIN_TOKEN`                       | `warn`                               | Invite your team under **Access**                                                                                                                                                          |
| `inactive_members`     | Members who haven't signed in for 90 days                                                | `warn`                               | Remove the members who no longer need access                                                                                                                                               |
| `expired_invites`      | Invites that expired before anyone accepted them                                         | `info`                               | Send a new invite, or remove the pending member                                                                                                                                            |
| `admins`               | More than 3 members with the `admin` role                                                | `info`                               | Give `editor` or `viewer` to people who don't manage members, tokens or apps                                                                                                               |
| `tokens_no_expiry`     | Active API tokens without an expiry date                                                 | `warn`                               | Create a replacement with an expiry, then revoke the old token                                                                                                                             |
| `tokens_unused`        | Active API tokens older than 30 days that haven't been used for 90 days                  | `warn`                               | Revoke them                                                                                                                                                                                |
| `tokens_broad`         | Active API tokens with the `write` or `manage` scope that reach every app                | `info`                               | Replace them with tokens limited to the apps and scopes they need                                                                                                                          |
| `revenuecat_signature` | Apps that receive RevenueCat webhooks without a signing secret                           | `warn`                               | Enable webhook signing in RevenueCat and save the secret in the app's **Settings**                                                                                                         |
| `scrubbing_off`        | Apps with server-side scrubbing turned off                                               | `warn`                               | Turn scrubbing back on in the app's **Privacy** section, unless you need raw values and have a legal basis to store them                                                                   |
| `retention_unset`      | Apps that keep every kind of data forever                                                | `info`                               | Choose retention periods in the app's **Privacy** section. See [Retention](docs/privacy.md#retention)                                                                                      |
| `failed_logins`        | Failed sign-ins in the last 24 hours                                                     | `warn` from 5, `risk` from 20        | Filter the activity log by `auth.login_failed` to see the emails tried and the client addresses. Rotate `ADMIN_TOKEN` if someone is guessing it, and block abusive addresses at your proxy |
| `access_denied`        | Denied requests in the last 7 days                                                       | `info`                               | Filter the activity log by `access.denied`. Adjust the member's role or apps if they need the access, or revoke a token that is being misused                                              |
