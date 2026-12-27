# Pulso integrations

English · [Español](integrations.es.md) · [SDK reference](sdk.md)

## Install

The JavaScript packages are published on npm under `@vdymirlabs`. Run the CLI in your app directory. It prompts for the server URL and the public key from **Settings**. The optional `--test` flag sends a real `pulso_test` event.

```sh
npx @vdymirlabs/pulso-cli init --test
```

The CLI detects the package manager and creates `pulso.ts` or `pulso.mjs` without overwriting existing files. Use `--dry-run` to preview the selection, `--skip-install` for existing dependencies or `--lang es` for Spanish prompts. `--help` lists every command and its flags. Import the generated client when your app starts. For physical devices, use an HTTPS endpoint reachable from the device.

To install only some modules, name them: `init --only errors` installs `@vdymirlabs/pulso-errors`, and `init --only errors,flags` creates a client with those two. See [Install only what you use](modules.md#install-only-what-you-use).

To install packages yourself, add `@vdymirlabs/pulso` and the integrations you need, such as `@vdymirlabs/pulso-expo`. Keep every `@vdymirlabs/pulso*` package on the same version. [SECURITY.md](../SECURITY.md#verify-pulso-releases) explains how to verify them.

### Install from source

To try changes that aren't released yet, build and pack the packages from the repository root with Bun 1.5 or newer, then point the CLI at them with `--local`:

```sh
bun install --frozen-lockfile
bun run --filter @vdymirlabs/pulso build
mkdir -p dist/packages
for p in packages/*; do (cd "$p" && bun pm pack --quiet --destination ../../dist/packages); done
export PULSO_REPO="$PWD"

# in your app directory, in the same shell
node "$PULSO_REPO/packages/cli/index.js" init --local "$PULSO_REPO/dist/packages" --test
```

## Expo Router

The CLI installs native dependencies through Expo. If you use React Native without Expo Router, follow the [manual setup](sdk.md#react-native-and-expo).

```tsx
import { Stack } from "expo-router";
import { PulsoProvider } from "@vdymirlabs/pulso-expo";
import { pulso } from "../pulso";

export default function Layout() {
  return (
    <PulsoProvider client={pulso}>
      <Stack />
    </PulsoProvider>
  );
}
```

Alternatively, pass `apiKey` and `endpoint` directly to the provider. Mount one root provider and avoid tracking screen views twice. Customize the generated client as needed.

```ts
import { createExpoPulso } from "@vdymirlabs/pulso-expo";
import { stalls } from "@vdymirlabs/pulso/performance";
import { AppState } from "react-native";

export const pulso = createExpoPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_…",
  debug: __DEV__,
  autoTrack: { device: false, screens: true, startup: true, network: true, install: true, opens: true },
  excludeScreens: ["/checkout/card"],
  performance: { instrumentFetch: true, sampleRate: 0.2 },
  integrations: [stalls({ appState: AppState, threshold: 500 })],
});
```

| Signal                 | Interpretation                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `screen.duration`      | Foreground time until navigation or unmount. Expo Router preserves templates such as `/users/[id]`.                                                                                         |
| `app.start`            | Time until the provider mounts, [from the start of the process](performance.md#app-start) with `@vdymirlabs/pulso-native`. Disable `startup` and call `markAppReady` for a later milestone. |
| `first_open`           | First observed launch for this key and storage. Clearing app data can reset the count.                                                                                                      |
| `app_open`             | Initial launch or return from the background                                                                                                                                                |
| `connectivity_changed` | NetInfo connectivity changes. Uploads pause offline.                                                                                                                                        |
| `js.stall`             | Delayed JS timer execution, which can include OS pauses                                                                                                                                     |

## Privacy and environments

```ts
import { createTypedPulso, mmkvStorage } from "@vdymirlabs/pulso";
type Events = { paywall_viewed: { source: "home" | "settings" } };
const client = createTypedPulso<Events>({
  endpoint,
  publicKey,
  consent: { analytics: false, performance: false, crashes: false },
  eventSampleRates: { paywall_viewed: 1 },
  compression: true,
  storage: mmkvStorage(mmkv),
});
client.setConsent({ analytics: true, performance: true });
client.track("paywall_viewed", { source: "home" });
```

Use an MMKV instance with `getString`, `set` and `remove`, or supply AsyncStorage directly. For isolated environments, register separate apps with distinct public keys and use `forEnvironment(env, { dev, staging, prod }, { endpoint })` from `@vdymirlabs/pulso`. Never pass an API token, the admin token or the RevenueCat webhook authorization as `publicKey`: the SDK refuses values starting with `sk_`, `pat_`, `rcw_` or `Bearer ` and stays disabled.

Persist consent in your app and pass it at initialization. Revoking a category removes its queued events. Requests already sent cannot be recalled. Performance requires analytics. Flags, session identifiers and explicit feedback are separate. To prevent all activity before consent, defer client creation. Call `reset()` at sign-out and await `identify()` before recording activity for a new account.

Default redaction masks common sensitive keys, email addresses in text and bearer credentials. Use opaque internal IDs, `beforeSend` for product-specific rules and `normalizeScreen` for identifying routes. Review screenshots, messages and contact emails before submitting feedback.

Under **Users**, confirm the user ID to delete linked records. The administrative endpoint `DELETE /api/apps/:appId/users/:userKey` requires a JSON body with `confirm` matching the ID. Deletion removes linked local revenue, changes historical totals and recalculates affected issues. It does not erase backups, free text in unrelated records, device storage or RevenueCat data. New events can recreate a profile. To export a user's data, set retention periods or configure server-side scrubbing, see [Privacy and data protection](privacy.md).

To follow one user through a single session, with screens, events, errors, performance samples and feedback in order, see [Session timeline](sessions.md).

## RevenueCat

Configure Purchases first. Add `revenueCat({ purchases: Purchases, entitlement: "pro" })` to the client's `integrations` array. Import `revenueCat` and `commerce` from `@vdymirlabs/pulso/revenuecat`. Keep the same internal ID in both systems.

```ts
const shop = commerce(pulso);
// Call each action in its own handler.
const showPaywall = () => shop.paywall(() => RevenueCatUI.presentPaywall());
const buy = () => shop.purchase(productId, () => Purchases.purchasePackage(selected));
const restore = () => shop.restore(() => Purchases.restorePurchases());
```

The listener syncs the customer alias, premium status and entitlement changes. Wrappers report only the operations passed to them. Purchases inside third-party paywalls may require separate instrumentation. Only webhooks contribute monetary amounts. Test cancellations and restores in the sandbox before release. See [Revenue](revenue.md) for how revenue and LTV by cohort are measured.

## Experiments and debugging

In **Flags**, create a string flag with a control value and a 50% rollout for the alternative. Give each experiment a new key. Use `useExperiment("paywall_v2")` from `@vdymirlabs/pulso/experiments` inside the provider at the point of exposure. Wait for an assignment and avoid defining the experiment as a local default. Simulated flags do not count as exposures.

In **Experiments**, enter the key and conversion event. Pulso counts one conversion per user after their first exposure for users first exposed in the selected interval. When you reuse a key, set the **run start** (and optionally the run end): exposures before the start are ignored, so users from an earlier run join the new one at their first exposure inside it. An optional conversion window limits conversions and revenue to that many hours after each exposure. Users who later saw another variant stay in their first one and are counted as crossovers. Revenue includes refunds and excludes sandbox transactions.

Each variant shows a Wilson interval for its conversion rate. Every other variant is compared with the control (the variant named `control`, the one you choose, or else the first) with a Newcombe interval for the difference in percentage points, the relative lift and a normal interval for the difference in revenue per user. A difference is called clear only when its interval excludes zero, and arms under 100 users are flagged as a low sample. These intervals assume a fixed analysis horizon. Choose the duration, goal and sample size in advance. There is no adjustment for repeated looks or multiple comparisons.

The API accepts the same options: `GET /api/apps/:appId/experiments?key=&goal=&start=&end=&windowHours=&control=`, with `start` and `end` as ISO 8601 dates or epoch milliseconds.

To keep an experiment with its expected split, run dates and a verdict that waits for mature data, save it as described in [Experiments](experiments.md).

With `debug` enabled, mount `<Debugger client={pulso} />` from `@vdymirlabs/pulso/devtools` on the web or `<PulsoDebugger client={pulso} />` from `@vdymirlabs/pulso-expo/debugger.js` on mobile. Pass `language="es"` for Spanish. Clearing the 50-event local history leaves the delivery queue intact. Disable debug mode in production.

**Live** refreshes the latest 50 events and screen views every three seconds while the page is visible. **Errors** highlights open issues affecting paying users and separates **active subscribers** (a paid production subscription covered the error) from **buyers** (any production purchase at any time, which does not prove lost revenue). It also shows which share of events carries a user ID, because anonymous errors cannot be matched to purchases, and version and OTA release details.

## Native diagnostics and JavaScript source maps

Install `@vdymirlabs/pulso-native`, add `nativeCrashes()` to `integrations` and rebuild with Expo Modules. Expo Go does not include this module. Android 11+ reports recent Java crashes in the main process without a stack, native crashes with the signal and the crashing thread from their tombstone (Android 12+), and ANRs with the main thread of their trace. iOS reads historical MetricKit crash and hang reports, with frames the server can symbolicate from a dSYM. Pass `app: { version, buildNumber }` to `createPulso` so reports match the exact build ([ANRs, hangs and native stacks](native-diagnostics.md)). MetricKit delivers crash reports shortly after the next launch, and the module forwards them as they arrive. Hang reports can take up to a day ([limitations](native-diagnostics.md#limitations)). These reports are not attributed to the current user or session. They cannot guarantee coverage of all native crashes.

Upload flat v3 source maps from CI with `PULSO_API_TOKEN` in the process environment: an API token created under **Access** with only the `sourcemaps` scope, limited to the app. Never embed it in the app. The deprecated `PULSO_ADMIN_TOKEN` still works with a warning. Match the stack filename exactly. Use `updateId` as the release for OTA bundles and the app version otherwise. Compose Hermes maps before uploading.

```sh
npx @vdymirlabs/pulso-cli upload-map --endpoint https://pulso.example.invalid \
  --app APP_ID --release VERSION_OR_UPDATE_ID --platform ios --file main.jsbundle --map ./main.jsbundle.map
```

The server strips `sourcesContent` and retains the original stack. JavaScript source maps cannot symbolicate native binaries: upload R8 mappings and dSYMs as described in [Native symbolication](symbolication.md).

## Performance checks

Run `bun run --filter @vdymirlabs/pulso bench` followed by `bun run --filter @vdymirlabs/pulso-dashboard bench:sdk`. The first uses Node.js (installed alongside Bun) with memory storage and simulated requests. The second measures all initially required gzip files with Vite and reports deferred modules separately. Heap estimates depend on garbage collection. Validate cold starts, memory and network traffic in production builds on target devices.
