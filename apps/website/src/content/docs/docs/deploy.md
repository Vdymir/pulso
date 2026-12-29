---
title: Deploy with Docker
description: Deploy the Pulso API and dashboard with Docker Compose, configure the public URL and back up SQLite.
head:
  - tag: title
    content: "Self-host app analytics with Docker | Pulso"
---

The image `ghcr.io/vdymir/pulso` holds the API and the dashboard, for `amd64` and `arm64`. You need Docker with Compose 2.24.4 or later, and an HTTPS proxy in front.

## Install

Download the two Compose files of the latest release into a folder of their own. The name of the folder becomes the Compose project name, which the data volume carries too.

```sh
mkdir pulso && cd pulso
curl -fsSLO "https://github.com/Vdymir/pulso/releases/latest/download/{docker-compose,compose.secrets}.yml"
```

Create the admin token once. The private directory restricts access on the host, while the file allows the container user to read it. Keep a copy in your secret manager.

```sh
mkdir -m 700 secrets &&
  openssl rand -hex 32 > secrets/admin_token &&
  chmod 444 secrets/admin_token
```

Write your settings in `.env`, with your HTTPS address in place of the example, and start Pulso. Compose reads the file on every command.

```sh
cat > .env <<'EOF'
COMPOSE_FILE=docker-compose.yml:compose.secrets.yml
PUBLIC_URL=https://example.invalid
EOF
docker compose up -d
```

The token is mounted at `/run/secrets/admin_token` via `ADMIN_TOKEN_FILE`. Recreate the container after rotating it. You can set `ADMIN_TOKEN` instead and leave out `compose.secrets.yml`; production requires exactly one of the two.

Compose publishes on `127.0.0.1:4318` for an HTTPS proxy on the same host. A proxy on the same Docker network can connect to `http://pulso:4318`. For a remote proxy, set `PULSO_BIND_ADDRESS` to a private IP and restrict firewall access to the proxy. `PULSO_HOST_PORT` changes only the host port. `PUBLIC_URL` does not configure TLS.

The process runs as UID and GID 1000, and must be able to write to `/data`, the database and its WAL and SHM files. For an existing root-owned volume, adjust permissions only on Pulso data before restarting.

## Update

[Back up](#back-up-before-an-upgrade), read the [release notes](https://github.com/Vdymir/pulso/releases) and get the new image:

```sh
docker compose exec pulso bun apps/server/src/backup-cli.ts create --dir /data/backups
docker compose pull
docker compose up -d
```

Pulso updates the database when it starts. To go back to the previous version, restore the backup as well.

### Choose a version

Set `PULSO_IMAGE` in `.env` to stay on a version until you change it. These tags exist for each release, here `0.15.0`:

| Tag        | Contents                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `latest`   | The newest release. The default                                                                                               |
| `0.13`     | The newest fix of 0.13                                                                                                        |
| `0.15.0`   | That release                                                                                                                  |
| `…-native` | Any of the above with the tools for [native crashes](https://github.com/Vdymir/pulso/blob/main/docs/symbolication.md). Larger |

```sh
echo 'PULSO_IMAGE=ghcr.io/vdymir/pulso:0.15.0' >> .env
```

GitHub signs where each image comes from. Check it with the [GitHub CLI](https://cli.github.com):

```sh
gh attestation verify oci://ghcr.io/vdymir/pulso:0.15.0 --repo Vdymir/pulso
```

### Build from source

From a checkout of the repository, `docker compose up -d --build` builds the image instead of downloading it, and `PULSO_IMAGE_TARGET=native` adds the native crash tools. To move an installation you built to the published image, keep the same token and Compose project name, so it finds the same volume, and run `docker compose pull` before `docker compose up -d`.

## Verify the deployment

Put HTTPS in front of port 4318. Sign in to the dashboard with the admin token, then invite your team as described below. Create an app and check that its webhook URL uses your public hostname. Only the public app key belongs in the SDK.

The image already carries the dashboard compressed with Brotli and gzip and sets its cache headers. A proxy only has to pass `Accept-Encoding`, `Cache-Control` and `Vary` through.

## Health and system status

`GET /health` needs no credential. It reads from the database and answers 200 `{"ok":true}`, or 503 `{"ok":false}` when that fails, so point your load balancer or uptime monitor at it. The image has a `HEALTHCHECK` that calls it every 30 seconds, and `docker compose ps` shows the result. Docker doesn't restart an unhealthy container by itself.

With `GET /health?background=1`, the 200 also says whether Pulso goes on with its alerts and monitors: `"background"` is `ok` or `stalled`. To be told when this server is down, run an [external probe](/docs/reference/external-probes/) on another machine.

Admins open **Security**, then **System**, to see the versions of Pulso and Bun, the size of its files, how much they grow, the space that is left and the events that each app received in the last 24 hours and 7 days. It warns before the disk is full, and then Pulso stops first what matters least. See [Where Pulso keeps its data](/docs/reference/storage/).

## Large apps

Dashboard reports run in up to two threads of their own, so SDKs keep sending while someone opens a report over millions of events. The threads start with the first report and use about 100 MB of memory in total. They need a second CPU core to work at the same time as the rest of the server.

As a reference, with 2 million events in one app, **Overview** for the last 30 days takes less than a second on a recent laptop.

## Team access

`ADMIN_TOKEN` is the owner credential. Use it to set Pulso up and as break-glass access, then give everyone else their own account so you can limit and revoke access per person.

An admin invites people under **Access** with an email, a name, a role and, optionally, the apps they may see. Pulso shows a one-time invite link that is valid for 7 days. Send it privately. The person opens it, chooses a password of at least 12 characters and then signs in with email and password. A new invite also works as a password reset: the old password stops working.

| Role     | Access                                                                                                                             |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `viewer` | Reads metrics, events, issues, feedback and flags                                                                                  |
| `editor` | Everything a viewer can, plus editing flags, changing issue and feedback status, linking fixes to issues and uploading source maps |
| `admin`  | Everything, including apps, keys, user data erasure, members and API tokens. Admins always see every app                           |

The dashboard session is an `HttpOnly`, `SameSite=Strict` cookie. It ends after 12 hours without activity, 7 days after sign-in at the latest, and as soon as an admin changes the member's role or apps, resets the password or removes the member. After 5 failed sign-ins for one account, or 30 from one client, within 15 minutes, Pulso refuses new attempts for a while. Rotating `ADMIN_TOKEN` signs out every session opened with it.

Members change their own password and sign out of their other sessions under **Preferences**, in the account menu. Changing the password asks for the current one and ends every other session of that member. Someone who signed in with `ADMIN_TOKEN` can end the other sessions opened with it.

Session cookies are marked `Secure` only when Pulso knows the connection uses HTTPS. Set `PUBLIC_URL=https://…`, or have your proxy send `X-Forwarded-Proto: https`. If the proxy also appends `X-Forwarded-For`, set `TRUST_PROXY=1` so sign-in limits and the audit log see each client's address instead of the proxy's.

For tools and CI, create API tokens under **Access** instead of sharing `ADMIN_TOKEN`: the `read` scope for the [MCP server](/docs/reference/mcp/), the `sourcemaps` scope for source map uploads, the `ota` scope to publish [Expo OTA updates](/docs/reference/ota/#publish-from-ci) and the `releases` scope for the [release registry](/docs/reference/release-registry/), each limited to the apps it needs. The secret is shown once, and tokens expire after 90 days by default. Never put a token in an app.

### Review activity and recommendations

Admins open **Security**, next to **Access**, to see recommendations about this server and the activity log. The activity log records who changed what, when and from which client address: sign-ins, failed sign-ins, denied requests and every change to members, tokens, apps, privacy settings, flags, issues and feedback. It never stores passwords, tokens, invite links or webhook secrets, and keeps entries for 365 days. Behind a reverse proxy, the address is the proxy's, because Pulso doesn't trust forwarded headers. API tokens can't read the log, so scripts call `GET /api/audit` with `ADMIN_TOKEN`. See the [audit log](/docs/reference/audit-log/) for every action and the [Security Center](/docs/reference/security-center/) for every check and how to fix it.

## Backups

Pulso keeps everything in one SQLite file, `/data/pulso.db` in the `pulso-data` volume, except the files of [Expo OTA updates](/docs/reference/ota/), which are in `/data/ota`, and the traces and logs of backends, in `/data/pulso-telemetry.db`. **Backups leave those traces and logs out** unless you [ask for them](/docs/reference/storage/#backups). Don't copy the file by hand while Pulso runs: recent data waits in `pulso.db-wal`, so the copy can be incomplete or damaged. Pulso makes its own copies, which are consistent while it receives events.

### Schedule backups

Set `PULSO_BACKUP_DIR` to turn them on. The first copy starts with the server.

```sh
export PULSO_BACKUP_DIR=/data/backups
docker compose up -d
```

| Variable                      | Default | Purpose                                                          |
| ----------------------------- | ------- | ---------------------------------------------------------------- |
| `PULSO_BACKUP_DIR`            | Unset   | Directory for the backups. Without it, Pulso makes none          |
| `PULSO_BACKUP_INTERVAL_HOURS` | `24`    | Hours between backups, from 1 to 720                             |
| `PULSO_BACKUP_KEEP`           | `7`     | Backups to keep. A new one that succeeds deletes the oldest ones |

Each backup is a complete database named after its UTC time, such as `pulso-20261221T160000Z.db`. Pulso checks its integrity before giving it that name. It also refuses to start a copy that wouldn't fit on the disk. When a backup fails, Pulso logs the error, keeps the earlier copies and tries again an hour later. **Security** warns admins about failed and outdated backups.

**Copy the backups to another machine.** `/data/backups` is in the same volume as the database, so it helps after a mistake or a bad upgrade, but not if you lose the disk or the volume. Mount a directory from another disk, or sync the files to external storage. If you mount one, UID 1000 must be able to write to it.

If you publish [Expo OTA updates](/docs/reference/ota/#run-it-in-production), each backup also copies their files to `pulso-ota-files`, in the same directory. Those files never change, so all the backups share one copy of each: a new backup only adds the new ones, and rotation deletes the ones that no backup needs any more. **Always copy `pulso-ota-files` together with the `.db` files.** When you sync them to another place, copy the folder first and the `.db` files after it, so that every database there finds its files.

A backup holds everything the database does: user data, password and token hashes, and webhook secrets. Pulso makes the files readable only by its own user. Keep the external copies private and encrypted.

### Back up before an upgrade

This works while Pulso runs:

```sh
docker compose exec pulso bun apps/server/src/backup-cli.ts create
docker compose exec pulso bun apps/server/src/backup-cli.ts list
```

Add `--dir /data/backups` if you haven't set `PULSO_BACKUP_DIR`. These copies count towards `PULSO_BACKUP_KEEP`. To keep one for longer, copy it somewhere else, with `pulso-ota-files` next to it.

### Restore a backup

Stop Pulso first. The command checks the backup and refuses to continue if the database is still in use.

```sh
docker compose stop pulso
docker compose run --rm pulso bun apps/server/src/backup-cli.ts restore pulso-20261221T160000Z.db
docker compose up -d
```

It also brings back the files of OTA updates that the server doesn't have, from the `pulso-ota-files` folder next to the backup. It never deletes files, so newer ones stay for the replaced database. If some are in neither place, the database is restored anyway, with a warning: put the folder next to the backup and restore again, or publish those updates again. Backups made before Pulso included these files work the same way.

The replaced database stays next to the new one as `pulso.db.before-restore-…`. Delete it once you've checked the result, because it takes space and holds personal data. If the current database is damaged and can't be read, add `--force`.

Restoring goes back in time in every way: members and API tokens you removed after the backup work again, and user data you erased returns. Review **Access** and repeat the deletions.

Practise a restore on another machine from time to time, and use `verify FILE` to check a copy, OTA files included, without restoring it. Without Docker, run the same commands as `bun run --filter @vdymirlabs/pulso-server backup create`, with the same `DATABASE_PATH`, `PULSO_TELEMETRY_PATH` and `PULSO_OTA_DIR` as the server.

Keep the volume when you replace the container.

## Ingest limits

The public key travels inside your app, so anyone can copy it and send events with it. A bug that sends in a loop has the same effect. Without a limit, either can fill the disk.

`PULSO_INGEST_LIMIT` sets the events per minute each app may send. An app can have its own limit, or none, under **Settings → Ingest limit**. There is no limit by default.

The limit is an average. After a quiet period, an app can send ten minutes' worth at once, and at least 1,000 events, so devices that come back online can deliver what they saved. Feedback counts as one event plus one for every 20 KB of screenshot, and a survey outcome counts as one. Flags and survey definitions are never limited. RevenueCat webhooks aren't either.

Over the limit, Pulso answers 429 and says when to try again. Devices keep their events and send them later, but their queues are small: if an app stays over the limit, they drop the oldest events. Choose a limit well above your busiest minute. **Security** warns you when an app has gone over it in the last 24 hours.

## Alerts

Pulso can tell your team in Slack, Microsoft Teams, Discord, email or your own webhook when an app breaks or its usage or revenue changes. You define the destinations on the server with `PULSO_ALERT_DESTINATIONS`, because they hold secrets, and choose what to be told in each app's **Alerts** section. See [Outbound alerts](/docs/reference/alerts/).

## Service monitors

An app can have [monitors](/docs/reference/service-monitors/) that check the URLs of its backend from this server. Without them, Pulso sends no such requests. They only reach public addresses, unless you list others:

| Variable                     | Default | Purpose                                                                                                                                                                                  |
| ---------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PULSO_MONITORS`             | `on`    | `off` stops every monitor of the server. Use it when you restore a backup on another machine, or the copy will check your services too                                                   |
| `PULSO_MONITOR_ALLOW`        | Unset   | Private hosts, `host:port`, addresses and networks that monitors may reach, separated by commas. Everyone who manages an app can use them                                                |
| `PULSO_MONITOR_HISTORY_DAYS` | `365`   | Days of [history](/docs/reference/service-history/) and [incidents](/docs/reference/service-incidents/) of monitors, from 7 to 1,095. About 75 MiB a year with 300 monitors every minute |

Monitors run on this machine, so they cannot tell when it is down. Use an [external probe](/docs/reference/external-probes/) for that.

## Traces and logs of backends

Backends can send their [traces](/docs/reference/backend-traces/) with OpenTelemetry to `/v1/traces`, and their [logs](/docs/reference/backend-logs/) to `/v1/logs`. Nothing is accepted until somebody creates a credential for them, and logs also need to be allowed in it. `PULSO_TRACES=off` and `PULSO_LOGS=off` refuse them all, and [other variables](/docs/reference/configuration/) set their limits, days and space.

Their requests are larger than those of the apps, up to 8 MiB. nginx refuses more than 1 MB by default, so raise it only there:

```nginx
location ~ ^/v1/(traces|logs)$ {
  client_max_body_size 8m;
  proxy_pass http://127.0.0.1:4318;
}
```

If your backends reach Pulso through a private network, your proxy does not have to publish those paths.

## Data retention

Pulso keeps everything until you delete it. In its **Privacy** section, each app can expire analytics, errors, feedback, screenshots and revenue after a number of days, and scrub personal data before storing it. Backups made before a deletion still hold the deleted data, so give them a retention period too. See [Privacy and data protection](/docs/reference/privacy/).

[Security policy](/docs/reference/security/)
