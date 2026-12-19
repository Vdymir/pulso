---
title: Deploy with Docker
description: Deploy the Pulso API and dashboard with Docker Compose, configure the public URL and back up SQLite.
---

Run from the repository root. Replace the example URL with your public HTTPS address. Generate the token once and store it securely for restarts.

```sh
export ADMIN_TOKEN="$(openssl rand -hex 32)"
export PUBLIC_URL="https://example.invalid"
docker compose up -d --build
```

## Verify the deployment

Put HTTPS in front of port 4318. Sign in to the dashboard with the admin token. Create an app and check that its webhook URL uses your public hostname. Only the public app key belongs in the SDK.

## Preserve the database

Compose mounts the pulso-data volume at `/data`. Back up `/data/pulso.db` using a SQLite-aware backup tool. Test a restore in a separate environment before upgrades. Avoid deleting the volume when replacing the container.

[Security policy](/docs/reference/security/)
