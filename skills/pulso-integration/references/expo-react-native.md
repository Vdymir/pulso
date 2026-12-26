# Expo and React Native

Packages: `@vdymirlabs/pulso` (core + `@vdymirlabs/pulso/react`), `@vdymirlabs/pulso-expo` (Expo Router auto-tracking,
peer deps `expo`, `expo-router`, `expo-application`, `expo-device`, `expo-updates`,
`@react-native-async-storage/async-storage`, `@react-native-community/netinfo`), and optionally
`@vdymirlabs/pulso-native` (OS crash reports, needs Expo Modules and a development/production build — not Expo Go).

## Install

The packages are on npm (unreleased changes: see `javascript.md` → Install). In the app:

```sh
npx @vdymirlabs/pulso-cli init --endpoint https://example.invalid --key pk_demo --test
```

When `package.json` has both `expo` and `expo-router`, the CLI installs `@vdymirlabs/pulso` + `@vdymirlabs/pulso-expo`,
runs `npx expo install expo-application expo-device expo-updates @react-native-async-storage/async-storage @react-native-community/netinfo`
and writes `pulso.ts` with `createExpoPulso`. For a physical device the endpoint must be HTTPS
and reachable from the device (`localhost` points at the device itself; the iOS simulator reaches
the host's `localhost`, the Android emulator uses `10.0.2.2`, and release builds block cleartext
HTTP by default — prefer an HTTPS URL or tunnel).

Native crash module (optional):

```sh
npx expo install @vdymirlabs/pulso-native
npx expo prebuild   # or rebuild your dev client / EAS build
```

## Expo Router (recommended path)

```ts
// pulso.ts
import { createExpoPulso } from "@vdymirlabs/pulso-expo";
import { nativeCrashes } from "@vdymirlabs/pulso-native"; // optional, needs a native rebuild
import { stalls } from "@vdymirlabs/pulso/performance";
import { AppState } from "react-native";

export const pulso = createExpoPulso({
  endpoint: process.env.EXPO_PUBLIC_PULSO_ENDPOINT,
  publicKey: process.env.EXPO_PUBLIC_PULSO_PUBLIC_KEY, // pk_…
  debug: __DEV__,
  autoTrack: { device: false, screens: true, startup: true, network: true, install: true, opens: true },
  excludeScreens: ["/checkout/card"],
  performance: { instrumentFetch: true, sampleRate: 0.2, tracePropagationTargets: ["https://api.example.invalid"] },
  integrations: [nativeCrashes(), stalls({ appState: AppState, threshold: 500 })],
});
```

```tsx
// app/_layout.tsx — mount exactly one provider at the root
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

`createExpoPulso` wires AsyncStorage, `AppState` (sessions + flush on background), app version/build,
`expo-updates` IDs and NetInfo. `PulsoProvider` from `@vdymirlabs/pulso-expo` tracks screens from route
templates (`/users/[id]`), `screen.duration`, and `app.start` on mount (from the start of the process when
`@vdymirlabs/pulso-native` is installed, from the creation of the client otherwise). Automatic events:
`first_open`, `app_open`, `connectivity_changed`. Do not also call `pulso.screen()` for the same
routes (double counting). For the reserved lifecycle events of the other SDKs (`app_installed`,
`app_updated`, `app_opened`, `app_backgrounded`), pass `autocapture: { lifecycle: true }` and set
`autoTrack: { opens: false, install: false }` so opens are not counted twice. React Native has no
automatic screens from `autocapture`; the provider above keeps recording them. Set `autoTrack.startup: false` and call `pulso.markAppReady()` later if the
first useful screen appears after data loads.

Inside components use hooks from `@vdymirlabs/pulso/react`:

```tsx
import { Button } from "react-native";
import { usePulso, useFlag } from "@vdymirlabs/pulso/react";

export default function Home() {
  const client = usePulso();
  const variant = useFlag("new-paywall", "control");
  return (
    <Button
      title="Send demo event"
      onPress={() => {
        client.track("demo_tap", { variant });
        void client.flush();
      }}
    />
  );
}
```

## React Native without Expo Router (manual)

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import { AppState, Platform } from "react-native";
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  storage: AsyncStorage,
  appState: AppState, // required for sessions and flush-on-background
  app: {
    version: Application.nativeApplicationVersion,
    buildNumber: Application.nativeBuildVersion,
    platform: Platform.OS,
    updateId: Updates.updateId,
    runtimeVersion: Updates.runtimeVersion,
    channel: Updates.channel,
  },
  device: { model: Device.modelName, os: Platform.Version },
});
```

Opt-in lifecycle events: add `autocapture: { lifecycle: true }` (only if the user wants it). With
`appState` it sends `app_installed`/`app_updated` (needs `app.version`), `app_opened` with
`fromBackground` and `app_backgrounded`, under analytics consent. It records no screens in React
Native: keep the navigation listener below.

In bare React Native without Expo modules, drop the `expo-*` imports and pass `app.version` from
your own build config. Wrap the tree in `PulsoProvider` from `@vdymirlabs/pulso/react`.

Screens with React Navigation (`useNavigationContainerRef` and `getCurrentRoute` are React
Navigation APIs):

```tsx
const navigationRef = useNavigationContainerRef();
<NavigationContainer
  ref={navigationRef}
  onReady={() => pulso.screen(navigationRef.getCurrentRoute()?.name ?? "Unknown")}
  onStateChange={() => {
    const route = navigationRef.getCurrentRoute();
    if (route) pulso.screen(route.name);
  }}
>
```

Call `pulso.markAppReady()` when the first useful screen renders.

## Storage, consent, identity

- AsyncStorage can lose the last write if the process dies immediately (fatal crash). Prefer a
  synchronous adapter: `storage: mmkvStorage(mmkv)` (`import { mmkvStorage } from "@vdymirlabs/pulso"`,
  MMKV instance with `getString`, `set`, `remove`). With `createExpoPulso`, pass `storage` too.
- Consent: `consent: { analytics: false, performance: false, crashes: false }` at creation, then
  `pulso.setConsent({ analytics: true, performance: true })`. Persist the choice yourself.
- Identity: `await pulso.identify(user.id)` after login; `await pulso.reset()` on logout.

## Surveys

Optional, for in-app surveys created in the dashboard. Mount one component that uses `useSurvey()`
from `@vdymirlabs/pulso/react` under `PulsoProvider`, and draw the survey with the app's own components
(a bottom sheet or modal works well). Autotracked events such as `app_open` can be survey triggers:

```tsx
const { survey, shown, dismiss, complete } = useSurvey();
useEffect(() => {
  if (survey) shown();
}, [survey, shown]);
// <SurveySheet survey={survey} onClose={dismiss} onSubmit={(answers) => complete(answers)} />
```

Outcomes are kept in `storage` and retried, so pass a persistent adapter. Without React, use
`pulso.onSurvey`, `surveyShown`, `dismissSurvey`, `completeSurvey` and `surveys()` as in
[javascript.md](javascript.md#surveys-only-if-the-user-wants-in-app-surveys).

## Crashes

- JS: unhandled errors via `ErrorUtils` and Hermes unhandled promise rejections — automatic.
  Use `pulso.captureException(error, { tags })` for handled errors.
- Native/OS: `nativeCrashes()` from `@vdymirlabs/pulso-native` in `integrations` reads Android 11+
  ApplicationExitInfo (Java crashes without stack, native crashes with the tombstone's crashing thread on Android 12+) and iOS MetricKit reports (crashes
  forwarded shortly after the next launch, as MetricKit delivers them; hangs up to a day later). Reports are not attributed to a user or session
  and need crash consent. Android ANRs and iOS MetricKit hangs are forwarded too. Pass
  `app: { version, buildNumber }` so reports match the exact build. Expo Go ignores the module silently.
- Source maps: upload from CI with `PULSO_API_TOKEN` (`sourcemaps` scope only) in the CI env. Use `updateId` as `--release`
  for OTA bundles, otherwise the app version. Compose Hermes maps first.

```sh
npx @vdymirlabs/pulso-cli upload-map --endpoint https://example.invalid \
  --app APP_ID --release VERSION_OR_UPDATE_ID --platform ios --file main.jsbundle --map ./main.jsbundle.map
```

## Debugger

With `debug: __DEV__`, mount `<PulsoDebugger client={pulso} />` from `@vdymirlabs/pulso-expo/debugger.js`
(`language="es"` for Spanish). It shows the last 50 events; clearing it does not clear the queue.
