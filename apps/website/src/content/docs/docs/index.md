---
title: Run Pulso locally
description: Run an empty Pulso instance with Bun, create your first public SDK key and, optionally, explore a demo with three apps in a separate database.
head:
  - tag: title
    content: "Run open source app analytics locally | Pulso"
---

Pulso is free and open source (MIT). Try it locally or host it on your own server. To deliver [Expo OTA updates](/docs/reference/ota/), use a server reachable over HTTPS. You can publish updates without enabling analytics.

Install Bun 1.5 or newer, then start an empty instance in a fresh checkout.

```sh
git clone https://github.com/Vdymir/pulso.git
cd pulso
bun install --frozen-lockfile
bun run --filter @vdymirlabs/pulso-dashboard build
bun run dev
```

Open [localhost:4318](http://localhost:4318) and sign in with the temporary admin token printed by the server. It changes on every run until you set `ADMIN_TOKEN`. Choose **New app** to get a public key. Keep the admin token out of your client.

Your data lives in `apps/server/pulso.db`. The server prints the path it uses when it starts.

## Optional demo

The demo creates three simulated apps with 60 days of activity. Keep it in its own database so it never mixes with your apps. Stop the server with <kbd>Ctrl</kbd>+<kbd>C</kbd>, then run these commands from the repository root in Bash or Zsh.

```sh
DATABASE_PATH="$PWD/demo.db" bun run --filter @vdymirlabs/pulso-server seed
DATABASE_PATH="$PWD/demo.db" bun run dev
```

To return to your own instance, stop the demo and run `bun run dev`.

## Next steps

- [Send your first event](/docs/first-event/)
- [Explore the demo](/docs/analysis/)
- [Choose a platform](/docs/platforms/)
- [Deploy with Docker](/docs/deploy/)
