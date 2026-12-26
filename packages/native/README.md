# @vdymirlabs/pulso-native

Operating system crash, ANR and hang reports for [Pulso](https://github.com/Vdymir/pulso) in Expo and React Native apps. The JavaScript SDK already captures unhandled JavaScript errors; this Expo module adds what it cannot see by reading what iOS and Android recorded about earlier runs. On iOS it reads MetricKit crash and hang diagnostics. On Android 11 and later it reads `ApplicationExitInfo` for Java crashes, native crashes and ANRs (Application Not Responding) of the main process. Each report is forwarded once, on a later launch, tagged `source: native` and with the version and build that produced it, so uploaded dSYMs and R8 mappings can symbolicate it. It also tells the SDK when the process started, so [`app.start`](#app-start) covers the whole launch. Use it when your crash-free and responsiveness metrics must include native failures.

## Prerequisites

- An Expo app (or a React Native app with Expo Modules installed). The module uses the Expo Modules API and autolinking, and `expo` is a required peer dependency.
- A development build or a release build. **Expo Go does not include this module**; there the integration silently does nothing.
- iOS 15.0 or later (the podspec deployment target), Swift 5.9 and the MetricKit framework, which the podspec links for you.
- Android: the module builds on any API level your app supports, but reports are only available on Android 11 (API 30) and later.
- `@vdymirlabs/pulso` (installed as a dependency) and a client created with `createPulso` or [`@vdymirlabs/pulso-expo`](https://www.npmjs.com/package/@vdymirlabs/pulso-expo). Keep every `@vdymirlabs/pulso*` package on the same version.
- A running Pulso server reachable from the device over HTTPS. See [Run locally](https://github.com/Vdymir/pulso/blob/main/README.md#run-locally) and [Deploy](https://github.com/Vdymir/pulso/blob/main/README.md#deploy).
- An app created in the Pulso dashboard and its public key (`pk_...`) from **Settings**. Clients only ever use the public key. Never put the admin token or an API token in an app.
- For readable native stacks (optional): a Pulso server built with the `native` Docker target, which adds `llvm-symbolizer` and R8 `retrace`, and an API token with only the `sourcemaps` scope for CI uploads. See [Native symbolication](https://github.com/Vdymir/pulso/blob/main/docs/symbolication.md).

## Installation

```sh
npx expo install @vdymirlabs/pulso-native
# or: npm install / bun add / pnpm add / yarn add @vdymirlabs/pulso-native
```

The package contains native code, so rebuild the app after installing it:

```sh
npx expo run:ios       # or: npx expo run:android (both run prebuild for you)
```

With EAS, create a new development or production build instead (`eas build`). An over-the-air update is not enough.

## Step-by-step setup

1. Install the package and rebuild the native app as shown above.
2. Add `nativeCrashes()` to the `integrations` of your Pulso client. `createExpoPulso` already sends the app version and build number; with `createPulso`, pass them in `app` (see the example under Usage).

   ```ts
   import { createExpoPulso } from "@vdymirlabs/pulso-expo";
   import { nativeCrashes } from "@vdymirlabs/pulso-native";

   export const pulso = createExpoPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
     integrations: [nativeCrashes()],
   });
   ```

3. Make sure crash consent is granted when the client starts (it is by default unless you pass `consent: { crashes: false }`).
4. Upload debug files for every release build from CI, so native frames show function names. Set `PULSO_API_TOKEN` in the CI environment, never in the app:

   ```sh
   # iOS: the dSYMs of the archive you ship
   npx @vdymirlabs/pulso-cli upload-dsym --endpoint https://pulso.example.invalid --app APP_ID \
     --file build/MyApp.xcarchive/dSYMs

   # Android, when R8 minification is on: the mapping of the same versionName and versionCode
   npx @vdymirlabs/pulso-cli upload-mapping --endpoint https://pulso.example.invalid --app APP_ID \
     --release 1.4.0 --build 42 --file android/app/build/outputs/mapping/release/mapping.txt
   ```

5. Test on an Android 11+ device or emulator, or a physical iOS device: crash or freeze the app, relaunch it, and open **Errors** in the dashboard. On iOS, MetricKit delivers a crash report a few seconds after the next launch and the module forwards it then; hang reports can take up to a day.

## Usage

`nativeCrashes()` returns a Pulso `Integration`. When the client starts, it:

1. Returns immediately if crash consent is off or the native module is not linked (Expo Go, web).
2. Asks the native module for reports recorded since the last read. Each platform stores its own cursor, so a report is never forwarded twice. On iOS the module subscribes to MetricKit when the app starts, because MetricKit only delivers diagnostics to subscribers, and keeps delivered reports on the device until they are read.
3. Sends each one with `client.captureNativeCrash()` as an unhandled error, detached from the current session and user.

| Report        | Error type                           | Fatal | Stack                                                                              |
| ------------- | ------------------------------------ | ----- | ---------------------------------------------------------------------------------- |
| Android crash | `AndroidCrash`, `AndroidNativeCrash` | Yes   | Java: none. Native, Android 12+: signal and crashing thread from the tombstone     |
| Android ANR   | `ANR`                                | Yes   | Main thread of the system's ANR dump (10,000 characters max) and the system reason |
| iOS crash     | `MetricKitCrash`                     | Yes   | Crashed thread, up to 100 frames, plus exception type, signal and reason (iOS 17+) |
| iOS hang      | `AppHang`                            | No    | Main thread, up to 100 frames, with the hang duration in the message               |

iOS frames use the `at <image> + 0x<offset> {<Mach-O UUID>}` format, which Pulso resolves with the dSYM that has the same UUID. Android reports carry the `versionName` and `versionCode` of the process that exited, so ANR stacks are retraced with the mapping of that exact build, even after an app update.

It works with any client, not only the Expo one. Pass the build so reports and live errors match:

```ts
import * as Application from "expo-application";
import { Platform } from "react-native";
import { createPulso } from "@vdymirlabs/pulso";
import { nativeCrashes } from "@vdymirlabs/pulso-native";

export const pulso = createPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  app: {
    version: Application.nativeApplicationVersion,
    buildNumber: Application.nativeBuildVersion,
    platform: Platform.OS,
  },
  integrations: [nativeCrashes()],
});
```

### App start

With this package installed, `app.start` counts from the start of the process, so it includes native launch and loading the JavaScript bundle. `createExpoPulso` needs nothing else. With `createPulso`, pass `nativeLaunch()`:

```ts
import { createPulso } from "@vdymirlabs/pulso";
import { nativeLaunch } from "@vdymirlabs/pulso-native";

export const pulso = createPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  launch: nativeLaunch(),
});
```

Call it once, right before you create the client. It returns `null` after a JavaScript reload, which is not a new start, and without the native module (Expo Go, web). Background launches are not recorded, and a launch that iOS prewarmed counts from the creation of the client. See [App start](https://github.com/Vdymir/pulso/blob/main/docs/performance.md#app-start).

### Limitations

- MetricKit delivers a crash report a few seconds after the next launch, dated at the time of the crash. The module emits an event when MetricKit delivers it and `nativeCrashes()` forwards it in the same run. On Expo SDKs older than 52, whose modules cannot add listeners, it is forwarded on the following launch. Hang reports can take up to a day and are dated at the end of MetricKit's reporting interval. It reports only the crashed or hung thread.
- Java crash exits carry no stack, and native crash exits carry none on Android 11. Android records exits only for the main process.
- On Android, the build is stored in the exit record when `nativeCrashes()` runs. Exits of a run where it did not run (no crash consent, or an older version of this package) carry no build and are not symbolicated.
- There is no in-app hang watchdog for React Native; hangs come from MetricKit on iOS and ANRs from Android.
- System libraries are not symbolicated. Upload your NDK libraries with `pulso upload-symbols` to resolve their frames. Out-of-memory kills, background terminations and launch watchdog kills are not reported.
- Reports describe a previous run, so they are not attributed to the current user or session. Neither platform guarantees that every crash or hang is recorded.

## Privacy and consent

Crash, ANR and hang reports follow the `crashes` consent switch, which is separate from analytics and performance. The module reads reports at client start and whenever MetricKit delivers new ones, only while crash consent is granted; otherwise the reports stay on the device and are read later with consent. Reports contain the type, timestamp, app version and build, a message and a stack, with no user or session identifiers.

```ts
pulso.setConsent({ crashes: false }); // stop reporting errors, including native reports
```

## Documentation

- [ANRs, hangs and native stacks](https://github.com/Vdymir/pulso/blob/main/docs/native-diagnostics.md)
- [Native symbolication](https://github.com/Vdymir/pulso/blob/main/docs/symbolication.md)
- [Native diagnostics and JavaScript source maps](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md#native-diagnostics-and-javascript-source-maps)
- [Release health](https://github.com/Vdymir/pulso/blob/main/docs/release-health.md)
- [Privacy and data protection](https://github.com/Vdymir/pulso/blob/main/docs/privacy.md)

## License

MIT
