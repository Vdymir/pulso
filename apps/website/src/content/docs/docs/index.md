---
title: Run Pulso locally
description: Run Pulso locally with Bun, explore a demo with three apps, and create your first public SDK key.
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

## Next steps

- [Send your first event](/docs/first-event/)
- [Explore the demo](/docs/analysis/)
- [Choose a platform](/docs/platforms/)
- [Deploy with Docker](/docs/deploy/)
