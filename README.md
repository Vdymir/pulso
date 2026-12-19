# Pulso

English · [Español](README.es.md)

[Platform SDKs and typed events](docs/platforms.md) · [Samples](examples/README.md) · [Protocol v1](protocol/README.md)

Pulso is a self-hosted analytics platform for web, React Native, Expo, Node.js, Swift, Android and Flutter apps. Compare the revenue and health of your apps in one dashboard, then investigate individual releases, funnels and errors.

Connect RevenueCat to see which issues affect paying customers and how much revenue each platform generates.

[SDK reference](docs/sdk.md) · [Installation and integrations](docs/integrations.md) · [MIT license](LICENSE)

## Run locally

Use Bun 1.5 or later. From the repository root, run the following commands.

```sh
bun install --frozen-lockfile
bun run --filter @pulso/dashboard build
# Optional demo with three simulated apps and 60 days of activity
(cd apps/server && bun src/seed.ts)
bun run dev
```

Open [localhost:4318](http://localhost:4318) and enter the temporary admin token printed by the server. Select **New app** to get a public SDK key and a RevenueCat webhook URL.

The dashboard defaults to English. Select **Español** on the sign-in screen or in the header to switch languages. Pulso remembers the preference in that browser. Language changes leave event names, app data and user feedback untouched.

For hot reload, keep `bun run dev` running and run `bun run dev:dashboard` in another terminal. Vite proxies `/api` and `/v1` to the server.

## Instrument an app

[Build and install the local packages](docs/integrations.md#install-local-packages) before importing them. Create one client per app.

```ts
import { createPulso } from "@pulso/sdk";

export const pulso = createPulso({
  endpoint: "https://pulso.example.com",
  publicKey: "pk_…",
  app: { version: "1.4.0" },
  defaults: { "new-paywall": "control" },
});

pulso.screen("Progress");
pulso.track("workout_completed", { minutes: 32 });
```

The core SDK has no runtime dependencies. It batches events, persists an offline queue when storage is available and retries failed requests. Use `beforeSend` to filter events and `setConsent` to change collection preferences. See the [SDK guide](docs/sdk.md) for React hooks, native storage and error reporting.

## What you can measure

| Area        | Dashboard                                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Portfolio   | Net revenue, MRR, active users, subscriptions and open issues across apps                                                         |
| Engagement  | DAU, WAU, MAU, sessions, screens, funnels, weekly retention and user timelines                                                    |
| Reliability | Crash-free users and sessions by release, grouped errors, regressions, breadcrumbs and affected paying users                      |
| Performance | Startup, Web Vitals, custom spans, HTTP latency and error rates                                                                   |
| Revenue     | Gross sales, refunds, proceeds, MRR, ARR, churn, trials, billing issues, ARPU and revenue by product, store, country and platform |
| Product     | Feature flags, gradual rollouts, A/B experiments, live events and feedback with optional screenshots                              |

## Connect RevenueCat

1. Open **Settings** for your app in Pulso. Copy the webhook URL and authorization header.
2. Add a webhook under **Project settings → Integrations → Webhooks** in RevenueCat. Paste both values and choose the environments. If signing is enabled, save the signing secret in Pulso.
3. Use the same internal ID with `Purchases.logIn(user.id)` and `pulso.identify(user.id)`. For anonymous RevenueCat users, call `pulso.linkRevenueCat(await Purchases.getAppUserID())`.
4. Send a test event. Pulso acknowledges `TEST` without recording a sale.

Pulso deduplicates webhook deliveries by event ID, counts refunds as negative revenue and excludes sandbox events by default. MRR is an estimate based on the latest price and billing period of active paid subscriptions. Historical purchases require a separate import.

## Deploy

```sh
export ADMIN_TOKEN="$(openssl rand -hex 32)"
export PUBLIC_URL="https://pulso.example.com"
docker compose up -d --build
```

Store the admin token securely for future restarts. The container serves the API and dashboard together. Use HTTPS, persistent storage and regular backups of the SQLite database.

| Variable        | Default                                                    | Purpose                                                      |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------ |
| `ADMIN_TOKEN`   | Temporary in development, required in production           | Protects the dashboard and `/api`. Never embed it in an app. |
| `PUBLIC_URL`    | `http://localhost:4318`                                    | Public base URL for webhook setup                            |
| `DATABASE_PATH` | `apps/server/pulso.db` locally, `/data/pulso.db` in Docker | SQLite file                                                  |
| `PORT`          | `4318`                                                     | HTTP port                                                    |

## Development

| Directory                          | Contents                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------ |
| `packages/sdk`                     | TypeScript client, React bindings and optional integrations                          |
| `packages/expo`, `packages/native` | Expo Router tracking and OS crash diagnostics                                        |
| `packages/cli`                     | Project setup and source map uploads                                                 |
| `packages/mcp`                     | [MCP server](docs/mcp.md) that helps AI agents integrate Pulso and read app metrics  |
| `skills/pulso-integration`         | [Agent Skill](skills/README.md) that guides AI coding agents through SDK integration |
| `apps/server`                      | Effect 4 HTTP API, embedded SQLite, webhooks and metrics                             |
| `apps/dashboard`                   | React and Vite dashboard                                                             |

```sh
bun run test
bun run typecheck
bun run lint
bun fmt
bun run build
bun run --filter @pulso/sdk bench
bun run --filter @pulso/dashboard bench:sdk
```

Time series use UTC days. The dashboard uses one administrator token. JavaScript symbolication supports flat v3 source maps. Native binaries require platform-specific symbols. For fatal errors, use persistent synchronous storage where possible.

## License

[MIT](LICENSE) © 2026 Vladimir Castañeda
