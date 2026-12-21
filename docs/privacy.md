# Privacy and data protection

English · [Español](privacy.es.md) · [SDK reference](sdk.md) · [Security policy](../SECURITY.md)

Pulso runs on your own server, so the personal data your apps send stays in one SQLite file that you control. This guide explains what Pulso stores, the layers that keep personal data out of it, how long it keeps each kind of data and how to answer access and erasure requests.

## What Pulso stores

Everything lives in the SQLite file set by `DATABASE_PATH`, `/data/pulso.db` in Docker. Each row belongs to one app.

| Data                 | Contents                                                                                                                                                                                                                                                                     | Retention setting |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Events               | Name, time, session, user ID, anonymous ID, platform, app version and properties                                                                                                                                                                                             | `analyticsDays`   |
| Sessions             | Start, last activity, duration, event count and whether the session crashed                                                                                                                                                                                                  | `analyticsDays`   |
| Campaigns            | Source, medium, campaign, term and content of `campaign_open` events. Never URLs, referrers or click IDs                                                                                                                                                                     | `analyticsDays`   |
| Autocapture          | Only when an app turns it on: screen paths with IDs replaced, version and build of `app_installed` and `app_updated`, `fromBackground` of `app_opened`, and tag, `data-pulso` name, element ID and route of `element_clicked`. Never text, URLs, input values or other props | `analyticsDays`   |
| User profiles        | User ID, traits sent with `identify`, first and last seen                                                                                                                                                                                                                    | `analyticsDays`   |
| Anonymous ID links   | Which anonymous IDs belong to which user ID                                                                                                                                                                                                                                  | `analyticsDays`   |
| Performance          | Metric name, value, unit and attributes                                                                                                                                                                                                                                      | `analyticsDays`   |
| Survey responses     | Shown, dismissed or completed, the answers, user ID, anonymous ID, session, platform and app version                                                                                                                                                                         | `analyticsDays`   |
| Errors and crashes   | Type, message, stack, tags, extra data, breadcrumbs and device info. Issues group them and keep counters                                                                                                                                                                     | `errorsDays`      |
| Feedback             | Message, optional contact email, optional screenshot and metadata                                                                                                                                                                                                            | `feedbackDays`    |
| Feedback screenshots | The image attached to a feedback report                                                                                                                                                                                                                                      | `screenshotDays`  |
| Revenue              | RevenueCat events: product, price, store, country, transaction IDs and the webhook payload without attributes                                                                                                                                                                | `revenueDays`     |
| Dashboard team       | Member emails and names, password hashes, sessions and API token hashes                                                                                                                                                                                                      | Until removed     |
| App setup            | App names, public keys, webhook secrets, feature flags and source maps                                                                                                                                                                                                       | Until removed     |
| Alert notifications  | App name, issue type, scrubbed message, culprit and release, crash-free rates, or usage and revenue totals, with delivery status                                                                                                                                             | 30 days           |
| Audit log            | Dashboard and API actions: time, member email or token name, client address, target and details                                                                                                                                                                              | 365 days          |

Pulso doesn't store the IP addresses of your app's users: it doesn't record SDK traffic or webhooks. For the dashboard and `/api`, the server uses the caller's address in memory to throttle failed sign-ins, and stores it in the [audit log](#audit-log) with each sign-in attempt and recorded action. Your reverse proxy may still log addresses, so include its logs in your own retention plan. The SDKs keep a queue, consent choices and an anonymous ID on the device, plus the last app version and build when lifecycle autocapture is on. In the JavaScript SDK, `anonymousId: false` avoids persisting the anonymous ID.

## Privacy layers

Each layer limits what the next one receives:

1. **Consent in the SDK.** Analytics, crashes and performance are separate switches, and performance also requires analytics. Revoking one drops its queued data on the device.
2. **Redaction in the SDK.** Before sending, the SDKs replace the values of sensitive keys and mask email addresses, bearer tokens and secrets in URLs.
3. **Scrubbing on the server.** Before storing, the server applies the same rules and more, for every client.
4. **Retention.** Each app can delete data automatically after a period you choose.
5. **Erasure and export.** You can delete or download everything stored about one user.

### Consent and redaction in each SDK

| SDK                  | Consent                                                                                                  | Redaction                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| JavaScript           | `consent: { analytics, crashes, performance }` option, `setConsent({ ... })`                             | On by default. `redact: false` turns it off |
| Swift                | `configureConsent(analytics:crashes:performance:)`, `setConsent(_:)`                                     | Always on                                   |
| Android (Kotlin)     | `configureConsent(analytics, crashes, performance)`, `setConsent(granted)`                               | Always on                                   |
| Kotlin Multiplatform | `configureConsent(analytics, crashes, performance)`, `setConsent(value)`                                 | Always on                                   |
| Flutter              | `Pulso.create(consent: ...)`, `configureConsent(analytics:, crashes:, performance:)`, `setConsent(bool)` | Always on                                   |

The native SDKs persist consent and grant everything by default. If your app needs opt-in, turn collection off before tracking anything, or create the client only after consent. See [SDK privacy options](sdk.md#privacy-and-sampling) and [consent boundaries](integrations.md#privacy-and-environments).

## Server-side scrubbing

Scrubbing is on by default for every app. Before Pulso stores events, error reports (message, stack, extra data, breadcrumbs and tags), `identify` traits, device info and feedback metadata, it replaces:

| Found                                                                                                                                                                                                                             | Stored as           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Email addresses in text                                                                                                                                                                                                           | `[email]`           |
| Bearer tokens                                                                                                                                                                                                                     | `Bearer [redacted]` |
| `token`, `key`, `password`, `secret`, `access_token` and `api_key` values in URL query strings                                                                                                                                    | `?token=[redacted]` |
| JSON Web Tokens                                                                                                                                                                                                                   | `[jwt]`             |
| Card numbers that pass the Luhn check and start with a known card prefix                                                                                                                                                          | `[card]`            |
| Any value under a key that contains `password`, `passwd`, `token`, `authorization`, `cookie`, `secret`, `apikey`, `email`, `phone` or `creditcard`, in any case. `api_key`, `api-key`, `credit_card` and `credit-card` also match | `[redacted]`        |
| Any value under a key that contains one of the app's extra keys                                                                                                                                                                   | `[redacted]`        |

The key list is the same one the SDKs use, so scrubbing data that an SDK already redacted changes nothing. Scrubbing on the server also protects data from older SDK versions, JavaScript clients built with `redact: false` and direct HTTP callers.

Some values are kept on purpose:

- Identifiers: `id`, `userId`, `anonymousId`, `externalId` and `sessionId`, so events still join to users and sessions. Use opaque internal IDs, never email addresses, as user IDs: Pulso stores IDs exactly as sent.
- The feedback message and the contact email a person typed into the feedback form, because they chose to send them. Ask people not to include personal data in feedback, and review screenshots before you share them.

Scrubbing applies to data received from now on. It doesn't rewrite data that is already stored.

> **Behavior change.** If one of your JavaScript apps sets `redact: false`, the server now scrubs its data anyway. To keep storing that app's data as sent, turn scrubbing off for that app.

### Extra keys and turning scrubbing off

Open the app's **Privacy** section in the dashboard. There you can add extra keys, such as `address` or `dni`, and turn scrubbing off. Extra keys match property names in any case and as part of a longer name: `address` also matches `homeAddress` and `ipAddress`. Each key has 2 to 60 letters, digits, `_`, `.` or `-`, and an app can have up to 50.

Only turn scrubbing off when you need the raw values and have a legal basis to store them. Changing these settings requires the `admin` role or an API token with the `manage` scope.

## Retention

By default nothing expires. In the app's **Privacy** section, choose how long to keep each kind of data, or **Keep forever**. The dashboard offers common periods. Through the API, set any number of days from 7 to 3650, or `null` to keep the data until you delete it.

| Setting          | Deletes                                                                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `analyticsDays`  | Events, performance samples and survey responses by time, and sessions, user profiles and anonymous ID links by their last activity      |
| `errorsDays`     | Error and crash occurrences. An issue is removed once none of its occurrences remain                                                     |
| `feedbackDays`   | Feedback reports, including the message, contact email and screenshot                                                                    |
| `screenshotDays` | Only the screenshot of each feedback report. The report stays                                                                            |
| `revenueDays`    | RevenueCat events and the links between RevenueCat and Pulso users. This changes revenue history, MRR and the paying users behind issues |

Pulso applies the periods as soon as you save them, when the server starts and then every hour. The dashboard asks you to confirm before a shorter period deletes data. Deleted data can't be recovered from Pulso, and charts only show what is left, so a 90-day period leaves the earlier days of a one-year chart empty.

Starting points, to adapt to your own legal advice and needs:

| Data        | Suggestion                                       | Why                                                                                                                        |
| ----------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Analytics   | 13 months (395 days through the API) or 730 days | Enough to compare a month with the same month last year                                                                    |
| Errors      | 90 days                                          | Covers several releases. Fixed issues rarely need older occurrences                                                        |
| Feedback    | 365 days                                         | Keeps the context of open requests                                                                                         |
| Screenshots | 30 days                                          | Screenshots are the most likely to show personal data on screen                                                            |
| Revenue     | Keep, or longer than your longest billing period | Set it only if your accounting allows. With annual plans, use more than a year, such as 730 days, so MRR still counts them |

Pulso isn't your accounting system. App Store, Google Play and RevenueCat keep their own records of every transaction.

## Access, portability and erasure requests

When someone asks for their data or for its deletion, find their user ID: the ID your app passes to `identify`. People who never signed in appear in **Users** as `anon:` followed by their anonymous ID.

In the dashboard, open **Users** and select the person. **Download data (JSON)** exports everything Pulso stores about them, and **Delete this user’s data** erases it after you confirm the ID. Both require the `admin` role, and both are recorded in the [audit log](#audit-log) with a pseudonym instead of the user ID.

For scripts, create an API token under **Access** with the `manage` scope, limited to the app, and a short expiry. A bearer token doesn't need the dashboard's CSRF header. Replace the placeholders, and URL-encode the user ID if it contains reserved characters such as `/` or spaces.

```sh
export PULSO_URL="https://example.invalid"
export PULSO_TOKEN="pat_..."
APP_ID="APP_ID"
USER_ID="user_123"

# Export: profile, anonymous IDs, sessions, events, errors, performance, feedback, survey responses and purchases
curl -fsS "$PULSO_URL/api/apps/$APP_ID/users/$USER_ID/export" \
  -H "Authorization: Bearer $PULSO_TOKEN" -o "pulso-$USER_ID.json"

# Erase: the body must repeat the user ID. Returns 204 No Content
curl -fsS -X DELETE "$PULSO_URL/api/apps/$APP_ID/users/$USER_ID" \
  -H "Authorization: Bearer $PULSO_TOKEN" -H "content-type: application/json" \
  -d "{\"confirm\":\"$USER_ID\"}"
```

The export includes the user's anonymous activity before sign-in. Feedback screenshots appear as `has_screenshot` instead of the image. An unknown user ID returns an export with empty lists, so check the ID if the file is empty. HTTP 403 means the token lacks the `manage` scope, and HTTP 404 means an unknown app or one outside the token's apps.

Erasure removes the user's events, sessions, errors, performance samples, feedback, survey responses, profile, anonymous ID links and local revenue, and recalculates the affected issues. It doesn't reach backups, personal data inside free text of other records, data on the device or data in RevenueCat. If the app keeps sending events for that user, Pulso creates a new profile, so stop tracking them in the app too. To erase their data in RevenueCat, use RevenueCat's own deletion tools.

The same settings are available through the API. Reading them needs the `read` scope. Saving needs `manage`, takes the full object and returns how many rows were deleted right away:

```sh
curl -fsS -X PUT "$PULSO_URL/api/apps/$APP_ID/privacy" \
  -H "Authorization: Bearer $PULSO_TOKEN" -H "content-type: application/json" \
  -d '{"scrub":true,"scrubKeys":["address"],"retention":{"analyticsDays":395,"errorsDays":90,"feedbackDays":365,"screenshotDays":30,"revenueDays":null}}'
```

## Audit log

The audit log records who changed what in Pulso, so it holds personal data about your team rather than your app's users:

- The email of the member who acted, or the name of the API token, and the client address the server saw. Behind a reverse proxy, that address is the proxy's unless `TRUST_PROXY=1` is set.
- Member emails in the details of invites and member changes, and the email typed in each failed sign-in, which may belong to someone who isn't a member.
- A pseudonym for each end user whose data was exported or erased: `sha256:` followed by the first 16 hex characters of the SHA-256 hash of the user ID. It isn't salted, so anyone who knows the ID can match it. Treat it as pseudonymised personal data, not as anonymous data.

Passwords, tokens, session cookies, invite links and webhook secrets are never recorded. Entries are deleted after 365 days, when the server starts and then every hour. This period doesn't follow the apps' retention settings. Removing a member, deleting an app or erasing a user doesn't delete their entries, so the log can show that the erasure happened. Only the owner and admins can read the log. See [Audit log and Security Center](../SECURITY.md#audit-log-and-security-center) for the full list of actions.

## RevenueCat

RevenueCat webhooks include `subscriber_attributes`, which can hold the customer's email, phone number, name and IP address. Pulso never uses them, so it drops them before storing a webhook. When the server starts, it also removes them from webhooks stored by earlier versions.

## Deleted data and backups

Pulso enables SQLite's `secure_delete`, so erased and expired rows are overwritten in the database file instead of lingering in free pages. Backups, copies of the file and snapshots of the volume made before a deletion still contain the data. Give your backups a retention period too, and remember that restoring an old backup brings deleted data back.

[Scheduled backups](../apps/website/src/content/docs/docs/deploy.md#backups) are rotated: with the defaults, deleted data leaves them after 7 days. Copies you store elsewhere, and the `pulso.db.before-restore-…` file a restore leaves, stay until you delete them.

## Your responsibilities

Pulso is a tool. It helps you collect less, keep it for less time and answer requests, but compliance with the GDPR, the CCPA and similar laws remains the responsibility of whoever runs the server and the apps. That includes choosing a legal basis, asking for consent where it's required, describing Pulso in your privacy policy, securing the server and its backups, and answering requests on time. See the [security policy](../SECURITY.md) to protect your deployment.
