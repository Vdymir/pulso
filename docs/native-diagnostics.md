# ANRs, hangs and native stacks

Every native SDK forwards what the operating system recorded about earlier runs: crashes, Android ANRs (Application Not Responding) and Apple hangs. Reports go through the same **crashes** consent switch as other errors, are forwarded once, and are never attached to the current session or user, because they belong to a process that already ended. Their stacks use the protocol's native frame format, so they can be symbolicated with the R8 mapping or dSYM of the exact build.

[Versión en español](native-diagnostics.es.md)

| Report                   | Type                                 | Fatal | Source                                                                                      |
| ------------------------ | ------------------------------------ | ----- | ------------------------------------------------------------------------------------------- |
| Android crash            | `AndroidCrash`, `AndroidNativeCrash` | Yes   | ApplicationExitInfo, Android 11+. Native crashes on Android 12+: signal and crashing thread |
| Android ANR              | `ANR`                                | Yes   | ApplicationExitInfo, Android 11+: the system's reason and the main thread of its ANR dump   |
| Android main thread hang | `AppHang`                            | No    | `monitorHangs()` in the running app (Kotlin and KMP), with the blocked main thread's stack  |
| Apple crash              | `MetricKitCrash`                     | Yes   | MetricKit, iOS 14+ and macOS 12+: exception, signal and the crashed thread's frames         |
| Apple hang               | `AppHang`                            | No    | MetricKit hang diagnostics: duration and the main thread's frames                           |

## Android native crashes

On Android 12 and later, Android keeps a tombstone for each native crash and returns it with the exit record. The SDK reads it on the next launch and sends only:

- the signal and its code, the cause the system found (such as `null pointer dereference`) and the first 300 characters of the abort message, as the error message;
- the frames of the crashing thread, in the protocol's native frame format: `at <library> + 0x<offset> {<GNU build ID>} (<function>+<offset>)`. The library is its file name without the install path.

Registers, memory, other threads, memory maps, logs and open files in the tombstone are never sent. Upload the unstripped native libraries and Flutter `.symbols` files with `pulso upload-symbols` so the server can resolve file names and lines ([Native symbolication](symbolication.md)).

For example, an `AndroidNativeCrash` with the message `SIGSEGV (SEGV_MAPERR): null pointer dereference` and this stack:

```text
  at libcheckout.so + 0x604 {dbfdf43ad8cb33430e9a822e9146121d2cce4a4f} (charge+12)
  at libcheckout.so + 0x628 {dbfdf43ad8cb33430e9a822e9146121d2cce4a4f} (pay+20)
  at libc.so + 0x552cc {1b9fecf834d610f77e641f026ca7269b} (__libc_init+116)
```

## Exact builds

- **Android:** when `collectNativeCrashes` runs, the SDK stores the running version and build number with Android's exit record for this process (`setProcessStateSummary`). A report read after an app update therefore names the build it happened in, not the one that reads it. Exits recorded before this version of the SDK carry no build and are not symbolicated.
- **Apple:** MetricKit reports carry the app version and build of the run that produced them, and each frame carries its image's Mach-O UUID.
- Send the build number with live events too, so JVM crash handler reports and hangs can be matched:

```swift
// Swift: CFBundleShortVersionString and CFBundleVersion are read from Info.plist.
await client.collectNativeCrashes()            // MetricKit crashes and hangs
```

```kotlin
// Android
val client = Pulso("pk_demo", "https://example.invalid", filesDir,
    version = BuildConfig.VERSION_NAME, buildNumber = BuildConfig.VERSION_CODE.toString())
val uninstall = client.installCrashHandler()   // JVM crashes with their stack
client.collectNativeCrashes(context)           // crashes and ANRs of earlier runs
val stopHangs = client.monitorHangs()          // main thread blocked for 2 s or more
```

```dart
// Flutter
final client = await Pulso.create(publicKey: 'pk_demo', endpoint: 'https://example.invalid',
    appVersion: '1.4.0', buildNumber: '42');
await client.collectNativeCrashes();           // iOS crashes and hangs, Android crashes and ANRs
```

```kotlin
// Kotlin Multiplatform
val pulso = Pulso("https://example.invalid", "pk_demo", "android", restored, persist,
    appVersion = "1.4.0", buildNumber = "42", post = post)
pulso.collectNativeCrashes(context)            // androidMain; collectNativeCrashes() on iOS
val stop = pulso.monitorMainThreadHangs(worker = { block -> executor.execute(block) })
```

```ts
// React Native and Expo: pass the build in `app`, add nativeCrashes() from @vdymirlabs/pulso-native.
createPulso({ endpoint, publicKey, app: { version, buildNumber }, integrations: [nativeCrashes()] });
```

## Hang monitoring in the running app

`monitorHangs(thresholdMs = 2000)` (Android SDK) and `monitorMainThreadHangs(worker, thresholdMs)` (KMP on Android) post a check to the main thread from a background thread. When the check has not run after the threshold, they report one non-fatal `AppHang` with the main thread's stack and wait for the thread to recover before watching again. Nothing is posted while crash reporting is off. Both return a function that stops monitoring; on other platforms they do nothing. `monitorHangs(thread, post, thresholdMs)` watches any thread that runs posted work, such as a desktop UI thread.

Apple apps rely on MetricKit for hangs: it captures them with lower overhead than an in-process watchdog and delivers them with the next payload.

## Limitations

- MetricKit hands a crash report to the app a few seconds after its next launch, dated at the time of the crash. If the app is reopened within a second or two of crashing, the report waits for the launch after that. Hang reports can take longer, up to MetricKit's daily delivery, and are dated at the end of its reporting interval. Only the crashed or hung thread is sent.
- The Swift SDK forwards reports as MetricKit delivers them, so `collectNativeCrashes()` returns only the reports that were already waiting when it ran. Flutter, KMP and React Native read the reports MetricKit has delivered each time `collectNativeCrashes()` or `nativeCrashes()` runs, usually at startup, so a crash report delivered after that call is sent on the following launch.
- MetricKit crash and hang diagnostics exist since iOS 14, but the Swift package, the Flutter plugin and the Expo module (`@vdymirlabs/pulso-native`) require iOS 15.
- Android records exits only for the main process. ANR traces are truncated to the main thread and 10,000 characters. Java crash exits carry no stack; use `installCrashHandler()` for JVM crashes. Native crash exits carry no stack on Android 11.
- The in-app watchdog reports the stack at the moment the threshold passes, which may be after the slow work started. It is not available in Swift, Flutter (Dart isolate) or React Native JavaScript; those rely on the operating system reports.
- None of these report every crash or hang. Background terminations by the system, out-of-memory kills and watchdog kills during launch are not covered.
