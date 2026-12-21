---
title: Deploy with Docker
description: Deploy the Pulso API and dashboard with Docker Compose, configure the public URL and back up SQLite.
---

## Before upgrading

Compose publishes on `127.0.0.1:4318` for an HTTPS proxy on the same host. A proxy on the same Docker network can connect to `http://pulso:4318`. For a remote proxy, set `PULSO_BIND_ADDRESS` to a private IP and restrict firewall access to the proxy. `PULSO_HOST_PORT` changes only the host port. `PUBLIC_URL` does not configure TLS.

The process runs as UID and GID 1000. Stop the instance, create and verify a backup, and ensure this user can write to `/data`, the database and its WAL and SHM files. For an existing root-owned volume, adjust permissions only on Pulso data before restarting. Keep the same token and Compose project name.

## File-based installation

Use Docker Compose 2.24.4 or later from the repository root. For a fresh install in Bash or Zsh, create the file once. The private directory restricts access on the host while the file allows the container user to read it.

```sh
mkdir -m 700 secrets &&
  openssl rand -hex 32 > secrets/admin_token &&
  chmod 444 secrets/admin_token
```

Keep a copy of the token in your secret manager. When migrating, put your existing token in that file instead of generating another. Replace the placeholder with your HTTPS address.

```sh
export PUBLIC_URL="https://example.invalid"
docker compose -f docker-compose.yml -f compose.secrets.yml up -d --build
```

The file is mounted at `/run/secrets/admin_token` via `ADMIN_TOKEN_FILE`. Use both Compose files on each upgrade and recreate the container after rotating the secret. Existing deployments may still use `docker compose up -d --build` with `ADMIN_TOKEN` set. Production requires exactly one credential source.

## Verify the deployment

Put HTTPS in front of port 4318. Sign in to the dashboard with the admin token, then invite your team as described below. Create an app and check that its webhook URL uses your public hostname. Only the public app key belongs in the SDK.

## Health and system status

`GET /health` needs no credential. It reads from the database and answers 200 `{"ok":true}`, or 503 `{"ok":false}` when that fails, so point your load balancer or uptime monitor at it. The image has a `HEALTHCHECK` that calls it every 30 seconds, and `docker compose ps` shows the result. Docker doesn't restart an unhealthy container by itself.

Admins open **Security**, then **System**, to see the Pulso and Bun versions, the size of the database and its WAL, the reusable space inside it, the free space of its volume and the events each app received in the last 24 hours and 7 days. It warns when less than 20% of the volume is free or the WAL is larger than 1 GiB, and reports a risk below 5% or when the WAL no longer fits in the free space. Scripts call `GET /api/system` with `ADMIN_TOKEN`.

## Team access

`ADMIN_TOKEN` is the owner credential. Use it to set Pulso up and as break-glass access, then give everyone else their own account so you can limit and revoke access per person.

An admin invites people under **Access** with an email, a name, a role and, optionally, the apps they may see. Pulso shows a one-time invite link that is valid for 7 days. Send it privately. The person opens it, chooses a password of at least 12 characters and then signs in with email and password. A new invite also works as a password reset: the old password stops working.

| Role     | Access                                                                                                    |
| -------- | --------------------------------------------------------------------------------------------------------- |
| `viewer` | Reads metrics, events, issues, feedback and flags                                                         |
| `editor` | Everything a viewer can, plus editing flags, changing issue and feedback status and uploading source maps |
| `admin`  | Everything, including apps, keys, user data erasure, members and API tokens. Admins always see every app  |

The dashboard session is an `HttpOnly`, `SameSite=Strict` cookie. It ends after 12 hours without activity, 7 days after sign-in at the latest, and as soon as an admin changes the member's role or apps, resets the password or removes the member. After 5 failed sign-ins for one account, or 30 from one client, within 15 minutes, Pulso refuses new attempts for a while. Rotating `ADMIN_TOKEN` signs out every session opened with it.

Session cookies are marked `Secure` only when Pulso knows the connection uses HTTPS. Set `PUBLIC_URL=https://…`, or have your proxy send `X-Forwarded-Proto: https`. If the proxy also appends `X-Forwarded-For`, set `TRUST_PROXY=1` so sign-in limits and the audit log see each client's address instead of the proxy's.

For tools and CI, create API tokens under **Access** instead of sharing `ADMIN_TOKEN`: the `read` scope for the [MCP server](/docs/reference/mcp/) and the `sourcemaps` scope for source map uploads, each limited to the apps it needs. The secret is shown once, and tokens expire after 90 days by default. Never put a token in an app.

### Review activity and recommendations

Admins open **Security**, next to **Access**, to see recommendations about this server and the activity log. The activity log records who changed what, when and from which client address: sign-ins, failed sign-ins, denied requests and every change to members, tokens, apps, privacy settings, flags, issues and feedback. It never stores passwords, tokens, invite links or webhook secrets, and keeps entries for 365 days. Behind a reverse proxy, the address is the proxy's, because Pulso doesn't trust forwarded headers. API tokens can't read the log, so scripts call `GET /api/audit` with `ADMIN_TOKEN`. See [Audit log and Security Center](/docs/reference/security/#audit-log-and-security-center) for every action, every check and how to fix it.

## Preserve the database

Compose mounts the pulso-data volume at `/data`. Back up `/data/pulso.db` using a SQLite-aware backup tool. Test a restore in a separate environment before upgrades. Avoid deleting the volume when replacing the container.

## Data retention

Pulso keeps everything until you delete it. In its **Privacy** section, each app can expire analytics, errors, feedback, screenshots and revenue after a number of days, and scrub personal data before storing it. Backups made before a deletion still hold the deleted data, so give them a retention period too. See [Privacy and data protection](/docs/reference/privacy/).

[Security policy](/docs/reference/security/)
