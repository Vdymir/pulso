![Pulso — Self-hosted app analytics for usage, crashes and revenue](docs/brand/github-social-preview.png)

# Pulso

English · [Español](README.es.md)

**Pulso is a free, open source alternative** to Google Analytics, Sentry, PostHog, Expo Observe and EAS Update. Pulso is [MIT licensed](LICENSE). You pay for your own infrastructure.

Track usage and revenue, investigate crashes, run experiments and ship [signed Expo updates](docs/ota.md) from your own server.

[Platform SDKs and typed events](docs/platforms.md) · [Samples](examples/README.md) · [Protocol v1](protocol/README.md)

Pulso supports web, React Native, Expo, Node.js, Swift, Android and Flutter apps. Compare the revenue and health of your apps in one dashboard, then investigate individual releases, funnels and errors.

Build [saved reports](docs/reports.md) with your own metrics, date ranges and filters.

Connect RevenueCat to see which issues affect paying customers and how much revenue each platform generates.

[SDK reference](docs/sdk.md) · [Performance and tracing](docs/performance.md) · [Installation and integrations](docs/integrations.md) · [Modules](docs/modules.md) · [Privacy](docs/privacy.md) · [Alerts](docs/alerts.md) · [Service monitors](docs/service-monitors.md) · [Service incidents](docs/service-incidents.md) and [their impact](docs/incident-impact.md) · [External probes](docs/external-probes.md) · [Cohorts](docs/cohorts.md) · [Experiments](docs/experiments.md) · [Surveys](docs/surveys.md) · [Native symbolication](docs/symbolication.md) · [ANRs and hangs](docs/native-diagnostics.md) · [MIT license](LICENSE) · [Revenue and LTV](docs/revenue.md) · [Tracking plan checks](docs/tracking-plan.md) · [Expo OTA updates](docs/ota.md) · [Release registry](docs/release-registry.md) · [Compare releases](docs/release-comparison.md) · [Release recommendations](docs/release-recommendations.md) · [Automatic pauses](docs/ota-policies.md) · [Issue diagnostics](docs/issue-diagnostics.md) · [Issue fixes](docs/issue-fixes.md) · [Did a fix work?](docs/issue-verification.md) · [Code of an issue](docs/issue-checkout.md) · [Reproduce an issue](docs/issue-reproduction.md) · [Regression test](docs/issue-regression.md)

![Pulso portfolio comparing net revenue, MRR, active users and crash-free sessions across three demo apps](docs/screenshots/01-portfolio.png)

See [campaign attribution](docs/attribution.md) to compare user acquisition with session sources.

## Run locally

Use Bun 1.5 or later. From the repository root, run the following commands.

```sh
bun install --frozen-lockfile
bun run --filter @vdymirlabs/pulso-dashboard build
# Optional demo with three simulated apps and 60 days of activity
(cd apps/server && bun src/seed.ts)
bun run dev
```

Open [localhost:4318](http://localhost:4318) and enter the temporary admin token printed by the server. Select **New app** to get a public SDK key and a RevenueCat webhook URL.

The dashboard defaults to English. Select **Español** on the sign-in screen or in **Preferences** to switch languages. Language changes leave event names, app data and user feedback untouched.

Open **Preferences** from the account menu to choose light or dark mode, a theme, a compact density, chart colors for color blindness, the hour format, the default period and the page Pulso opens with. They are saved in that browser, not on the server.

For hot reload, keep `bun run dev` running and run `bun run dev:dashboard` in another terminal. Vite proxies `/api` and `/v1` to the server.

## Instrument an app

Install the packages from npm with `npx @vdymirlabs/pulso-cli init`, as described in the [integration guide](docs/integrations.md#install). Create one client per app. If an app only needs error tracking, `init --only errors` installs [just that](docs/modules.md#install-only-what-you-use).

```ts
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: "https://pulso.example.invalid",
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
| Performance | Startup, screen loads, Web Vitals, traced spans, HTTP latency and error rates                                                     |
| Revenue     | Sales, refunds, proceeds, MRR, ARR, churn, trials, billing issues, ARPU, revenue by product, store, country, platform, cohort LTV |
| Product     | Feature flags, gradual rollouts, A/B experiments, live events and feedback with optional screenshots                              |
| Reports     | Saved dashboards per app with numbers, trends, top lists, filters and date ranges, private or shared                              |

Funnels can be open or closed, filter steps on event properties and split by platform or app version; session paths show what users do before or after any event. See [Funnels and paths](docs/funnels.md).

Your data stays on your server. Pulso scrubs emails, tokens and card numbers before storing them, lets each app expire old data and exports or erases everything about one user for access and erasure requests. See [Privacy and data protection](docs/privacy.md).

## Screenshots

All screenshots use the simulated demo data from `apps/server/src/seed.ts`.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/02-overview.png" alt="App overview with active users, sessions, crash-free rates, revenue and errors"><br><sub><b>Overview</b> · usage, stability and revenue for one app</sub></td>
    <td width="50%"><img src="docs/screenshots/11-revenue.png" alt="Revenue tab with net revenue, MRR, subscriptions, trials and churn"><br><sub><b>Revenue</b> · RevenueCat sales, MRR, trials and churn</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/05-experiments.png" alt="A/B experiment comparing control and v2 conversion with confidence intervals"><br><sub><b>Experiments</b> · conversion per variant with confidence intervals</sub></td>
    <td width="50%"><img src="docs/screenshots/06-funnels.png" alt="Three-step funnel from app open to paywall to trial"><br><sub><b>Funnels</b> · step conversion and time between steps</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/08-errors.png" alt="Grouped error issues with affected users and releases"><br><sub><b>Errors</b> · grouped issues, regressions and affected payers</sub></td>
    <td width="50%"><img src="docs/screenshots/10-performance.png" alt="Performance tab with startup percentiles and slow HTTP routes"><br><sub><b>Performance</b> · startup and HTTP latency percentiles</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/07-retention.png" alt="Weekly retention cohorts"><br><sub><b>Retention</b> · weekly cohorts</sub></td>
    <td width="50%"><img src="docs/screenshots/13-user-timeline.png" alt="User profile with plan, subscription, revenue and recent sessions"><br><sub><b>Users</b> · profile, subscription and sessions</sub></td>
  </tr>
</table>

<details>
<summary>More screenshots</summary>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/03-events.png" alt="Event explorer"><br><sub>Events</sub></td>
    <td width="50%"><img src="docs/screenshots/04-live.png" alt="Live event stream"><br><sub>Live</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/09-error-detail.png" alt="Error issue detail with affected and paying users, versions and platforms"><br><sub>Error detail</sub></td>
    <td width="50%"><img src="docs/screenshots/12-feedback.png" alt="User feedback inbox"><br><sub>Feedback</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/14-flags.png" alt="Feature flag list"><br><sub>Flags</sub></td>
    <td width="50%"><img src="docs/screenshots/15-flag-editor.png" alt="Feature flag editor with a 50% rollout"><br><sub>Flag editor</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/16-sdk-health.png" alt="SDK health for the JavaScript, Swift and Kotlin SDKs"><br><sub>SDK health</sub></td>
    <td width="50%"><img src="docs/screenshots/17-settings.png" alt="Settings with the public key and SDK snippets"><br><sub>Settings</sub></td>
  </tr>
</table>

The dashboard is also available in Spanish:

<img src="docs/screenshots/18-revenue-es.png" alt="Revenue tab in Spanish">

</details>

## Connect RevenueCat

1. Open **Settings** for your app in Pulso. Copy the webhook URL and authorization header.
2. Add a webhook under **Project settings → Integrations → Webhooks** in RevenueCat. Paste both values and choose the environments. If signing is enabled, save the signing secret in Pulso.
3. Use the same internal ID with `Purchases.logIn(user.id)` and `pulso.identify(user.id)`. For anonymous RevenueCat users, call `pulso.linkRevenueCat(await Purchases.getAppUserID())`.
4. Send a test event. Pulso acknowledges `TEST` without recording a sale.

Pulso deduplicates webhook deliveries by event ID, counts refunds as negative revenue and excludes sandbox events by default. MRR is an estimate based on the latest price and billing period of active paid subscriptions. Historical purchases require a separate import.

## Deploy

```sh
curl -fsSLO https://github.com/Vdymir/pulso/releases/latest/download/docker-compose.yml
export ADMIN_TOKEN="$(openssl rand -hex 32)"
export PUBLIC_URL="https://pulso.example.invalid"
docker compose up -d
```

This runs the published image, `ghcr.io/vdymir/pulso`, for `amd64` and `arm64`. From a checkout of this repository, `docker compose up -d --build` builds it instead. To update, run `docker compose pull` and `docker compose up -d` again.

Compose publishes only on `127.0.0.1:4318`. See the [deployment guide](apps/website/src/content/docs/docs/deploy.md) to keep the token in a file, choose a version, back up and upgrade.

Store the admin token securely for future restarts. Use it to set Pulso up and as break-glass access: invite your team as members with roles and give the MCP server and CI their own scoped API tokens, as described in [Team access](apps/website/src/content/docs/docs/deploy.md#team-access). Under **Security**, admins see recommendations for the server and an activity log of sign-ins, denied requests and changes, kept for 365 days. See [Audit log](docs/audit-log.md) and [Security Center](docs/security-center.md). **Security → System** shows storage and traffic, and `/health` backs the container health check: see [Health and system status](apps/website/src/content/docs/docs/deploy.md#health-and-system-status). The container serves the API and dashboard together. Use HTTPS, persistent storage and regular backups of the SQLite database, and choose [retention periods](docs/privacy.md#retention) for each app.

| Variable                                            | Default                                                    | Purpose                                                                                                                                             |
| --------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_TOKEN`                                       | Temporary in development when no file is configured        | Owner credential for the dashboard and `/api`. Never embed it in an app. Rotating it signs out the sessions opened with it.                         |
| `ADMIN_TOKEN_FILE`                                  | Unset                                                      | Path to a secret file. Set either this or `ADMIN_TOKEN` in production, never both.                                                                  |
| `PUBLIC_URL`                                        | `http://localhost:4318`                                    | Public base URL for webhook setup. With `https://`, session cookies are marked `Secure`                                                             |
| `TRUST_PROXY`                                       | Off                                                        | Set to `1` behind one reverse proxy that appends `X-Forwarded-For`, so sign-in limits and the audit log see client addresses                        |
| `PULSO_ALERT_DESTINATIONS`                          | Unset                                                      | JSON list of [destinations](docs/alert-destinations.md) for alerts and digests. Holds secrets                                                       |
| `PULSO_ALERT_DESTINATIONS_FILE`                     | Unset                                                      | Path to a file with the same JSON. Set either this or `PULSO_ALERT_DESTINATIONS`, never both                                                        |
| `PULSO_R8_JAR`, `PULSO_RETRACE`, `PULSO_SYMBOLIZER` | Found on the `PATH`; set in the `native` image             | R8 retrace and `llvm-symbolizer` or `atos` for [native symbolication](docs/symbolication.md) of Android and Apple crashes                           |
| `DATABASE_PATH`                                     | `apps/server/pulso.db` locally, `/data/pulso.db` in Docker | SQLite file                                                                                                                                         |
| `PULSO_OTA_DIR`                                     | `ota` next to the database                                 | Files of [Expo OTA updates](docs/ota.md). Backups include them                                                                                      |
| `PULSO_BACKUP_DIR`                                  | Unset                                                      | Directory for [scheduled backups](apps/website/src/content/docs/docs/deploy.md#backups). Without it, Pulso makes none                               |
| `PULSO_BACKUP_INTERVAL_HOURS`                       | `24`                                                       | Hours between backups, from 1 to 720                                                                                                                |
| `PULSO_BACKUP_KEEP`                                 | `7`                                                        | How many backups to keep                                                                                                                            |
| `PULSO_INGEST_LIMIT`                                | No limit                                                   | Events per minute each app may send, from 60 to 10,000,000. Each app can have [its own](apps/website/src/content/docs/docs/deploy.md#ingest-limits) |
| `PULSO_MONITORS`                                    | `on`                                                       | `off` stops every [service monitor](docs/service-monitors.md) of the server                                                                         |
| `PULSO_MONITOR_ALLOW`                               | Unset                                                      | Private hosts and networks that [monitors may reach](docs/service-monitors.md#private-services). Only public addresses otherwise                    |
| `PULSO_MONITOR_HISTORY_DAYS`                        | `365`                                                      | Days of [history](docs/service-history.md) and [incidents](docs/service-incidents.md) of monitors, from 7 to 1,095                                  |
| `PORT`                                              | `4318`                                                     | HTTP port                                                                                                                                           |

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
bun run --filter @vdymirlabs/pulso bench
bun run --filter @vdymirlabs/pulso-dashboard bench:sdk
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

Time series use UTC days. JavaScript symbolication supports flat v3 source maps. Native binaries require platform-specific symbols. For fatal errors, use persistent synchronous storage where possible.

## License

[MIT](LICENSE) © 2026 Vladimir Castañeda
