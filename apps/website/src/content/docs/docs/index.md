---
title: Run Pulso locally
---

Install Bun 1.5 or newer. Use a fresh checkout for the optional demo, which creates three simulated apps with 60 days of activity.

```sh
git clone https://github.com/Vdymir/pulso.git
cd pulso
bun install --frozen-lockfile
bun run --filter @pulso/dashboard build
# Optional demo
(cd apps/server && bun src/seed.ts)
bun run dev
```

Open [localhost:4318](http://localhost:4318) and sign in with the temporary admin token printed by the server. Choose **New app** to get a public key. Keep the admin token out of your client.

[Connect an app](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md) · [Platform SDKs](https://github.com/Vdymir/pulso/blob/main/docs/platforms.md) · [Deploy](https://github.com/Vdymir/pulso#deploy)
