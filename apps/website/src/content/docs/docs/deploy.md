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

Put HTTPS in front of port 4318. Sign in to the dashboard with the admin token. Create an app and check that its webhook URL uses your public hostname. Only the public app key belongs in the SDK.

## Preserve the database

Compose mounts the pulso-data volume at `/data`. Back up `/data/pulso.db` using a SQLite-aware backup tool. Test a restore in a separate environment before upgrades. Avoid deleting the volume when replacing the container.

[Security policy](/docs/reference/security/)
