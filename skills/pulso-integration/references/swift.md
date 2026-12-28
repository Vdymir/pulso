# Swift (iOS 15+, macOS 12+, tvOS 15+, watchOS 8+)

`Pulso` is an `actor`: every call from outside it needs `await`. Library product `Pulso` of the package
at `https://github.com/Vdymir/pulso`, from version 0.9.0.

## Install

Xcode: **File → Add Package Dependencies…** → enter `https://github.com/Vdymir/pulso`, keep **Up to Next
Major Version**, then add the `Pulso` library to the app target. SwiftPM:

```swift
// Package.swift
dependencies: [.package(url: "https://github.com/Vdymir/pulso", from: "0.9.0")],
targets: [.executableTarget(name: "App", dependencies: [.product(name: "Pulso", package: "pulso")])]
```

To work on the SDK itself, add `<PULSO_REPO>/sdks/swift` with **Add Local…** instead.

## Initialize once

```swift
import Pulso

// init throws unless publicKey starts with "pk_" and the endpoint is https
// (http is accepted only for localhost / 127.0.0.1).
let pulso = try Pulso(
  publicKey: "pk_demo",
  endpoint: URL(string: "https://example.invalid")!,
  debug: false,
  excludeScreens: ["Checkout/Card"],
  eventSampleRates: ["scroll": 0.05],
  beforeSend: { event in event["name"] as? String != "noisy_event" }  // return false to drop
)
```

Full signature: `init(publicKey: String, endpoint: URL, platform: String = Pulso.system,
suite: String? = nil, debug: Bool = false, excludeScreens: Set<String> = [],
eventSampleRates: [String: Double] = [:], modules: Set<PulsoModule> = all, deployment: PulsoDeployment = PulsoDeployment(), beforeSend: @escaping @Sendable (Properties) throws -> Bool = { _ in true },
transport: Transport? = nil) throws`. State (anonymous ID, queue, consent) persists in
`UserDefaults` (`suite` selects an app-group suite). App version comes from `CFBundleShortVersionString`.

To record the release and environment of each event, pass
`deployment: PulsoDeployment(releaseId: "checkout-2.4.0", environment: "production")`.
Leave out what the app cannot know, such as the `deploymentId` of a store binary. Never guess it.

For an app that only wants part of Pulso, pass `modules`, for example `modules: [.errors]`: the rest
records and requests nothing. Cases: `.errors`, `.analytics`, `.performance`, `.flags`, `.feedback` and
`.sessions` (crash-free rates without analytics).

Create it once and share it (a `static let`, an app-level property, or the SwiftUI `App` struct).
Avoid `try!` in production; fall back to not tracking if init throws.

## SwiftUI lifecycle

```swift
import SwiftUI
import Pulso

@main struct MyApp: App {
  let pulso = try! Pulso(publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!)
  @Environment(\.scenePhase) var phase

  var body: some Scene {
    WindowGroup {
      ContentView()
        .task {
          await pulso.collectNativeCrashes()  // MetricKit, iOS 14+/macOS 12+
          await pulso.screen("Home")
          await pulso.markAppReady()
        }
    }
    .onChange(of: phase) { value in
      if value == .background { Task { await pulso.background() } }  // ends session + flushes
    }
  }
}
```

Pass the client to views explicitly or through your own `EnvironmentKey`; the SDK does not ship one.

## Screens and events

```swift
.onAppear { Task { await pulso.screen("Settings") } }

Button("Subscribe") { Task { await pulso.track("purchase_tapped", ["variant": "v2"]) } }
await pulso.setSuperProperties(["theme": "dark"])
await pulso.screenDuration("Settings", 5200)  // ms
```

Numeric and UUID path segments in screen names become `[id]`. Typed helpers from the tracking
plan: `await pulso.track_purchase_completed(p_product: "premium", p_price: 9.99)` (see
`tracking-plan.md`).

## Consent

Default is all granted (persisted bitmask). Gate it before the first event:

```swift
await pulso.configureConsent(analytics: false, crashes: true, performance: false)
// later, after the user opts in
await pulso.setConsent(true)  // analytics + crashes + performance
let current = await pulso.consent  // ["analytics": …, "crashes": …, "performance": …]
```

Revoking analytics clears queued analytics events, pending feedback and identity.

## Identity and flags

```swift
await pulso.identify(user.id, traits: ["plan": "pro"])
try? await pulso.refreshFlags()  // identify does NOT fetch flags in Swift
let variant: String = await pulso.flag("new-paywall", fallback: "control")
let arm = await pulso.experiment("paywall_v2")  // tracks experiment_exposure once per variant
// logout
await pulso.reset()
```

## Errors, breadcrumbs, performance, feedback

```swift
await pulso.addBreadcrumb("ui", "Tapped pay", data: ["step": 2])
await pulso.captureException(error)
await pulso.captureMessage("Unexpected state")
await pulso.metric("feed.items", 42, unit: "count")
let end = await pulso.startSpan("load_feed"); _ = await end()
let items = try await pulso.measure("sync") { try await api.sync() }
await pulso.setTracePropagationTargets(["https://api.example.invalid"]) // traceparent only here
let load = await pulso.startScreenLoad("Checkout")
let request = await pulso.startRequest("GET", url: cartURL, parent: load)
var urlRequest = URLRequest(url: cartURL); request.apply(to: &urlRequest)
await request.end(status: 200)  // HTTP status, 0 for network failure
await load.end()
try await pulso.reportBug("Button does nothing", screenshot: nil)
```

## Surveys

Headless: Pulso delivers the questions and records outcomes, the app draws the UI. Needs analytics
consent; without it `surveys()` is empty, listeners never fire and outcomes are ignored.

```swift
// Surveys with a trigger open after the app tracks that event, once per process.
let token = await pulso.onSurvey { survey in
  Task { @MainActor in presenter.show(survey) }  // handlers run on the Pulso actor
}
let available = await pulso.surveys()             // cached 5 minutes; includes trigger == nil surveys
await pulso.surveyShown(survey.id)                // still offered later
await pulso.dismissSurvey(survey.id)              // never offered again
await pulso.completeSurvey(
  survey.id, answers: ["nps": .number(9), "uses": .choices(["Charts"]), "why": .text("Fast")])
await pulso.removeSurveyListener(token)
```

`PulsoSurvey` has `id`, `name`, `trigger` and `questions`; each `PulsoSurveyQuestion` has `id`,
`type` (`.rating` 1-5, `.nps` 0-10, `.single`, `.multiple`, `.text`), `prompt`, `required`,
`choices` and optional `lowLabel`/`highLabel`. Answer `.number` for rating and nps, `.text` for
single and text, `.choices` for multiple. Outcomes are persisted and retried like feedback
(`pendingSurveyResponses`). Never put survey answers in breadcrumbs or error reports.

Optional ready-made SwiftUI form (`docs/survey-ui-swift.md`), only if the app has no survey design
of its own. It records shown once, checks required questions and completes or dismisses through the
client, so consent still applies. Labels are English or Spanish (`.automatic`) or the app's own.

```swift
ContentView().pulsoSurveys(pulso)  // opens triggered surveys in a sheet; swipe away = dismiss
// A survey from surveys(): opens in a sheet, back to nil when it ends; swipe away = dismiss.
FeedbackButton().pulsoSurvey(item: $survey, client: pulso, labels: .automatic) { outcome in
  print(outcome)  // .completed(answers) or .dismissed
}
```

## Crashes

There is no in-process crash handler in Swift. `await pulso.collectNativeCrashes()` subscribes to
MetricKit and forwards crash diagnostics delivered since the previous launch (returns the count;
0 on other platforms or without crash consent). Call it once at startup. Reports arrive late (often
the next day), are dated at the end of the MetricKit interval, carry a call-stack tree JSON as
stack, and are not attributed to the current user/session. Each report is forwarded once.
MetricKit hangs are forwarded as non-fatal `AppHang` reports. Frames use the protocol's native
format with the image UUID, and `CFBundleVersion` is sent as the build number, so the exact build
can be matched.

## Autocapture (opt-in)

Off by default. Turn it on once at launch, after creating the client:

```swift
// UIKit app: screens and lifecycle (.all = [.screens, .lifecycle])
let stop = await pulso.enableAutocapture()
// SwiftUI app: lifecycle only, keep calling screen(_:)
let stop = await pulso.enableAutocapture([.lifecycle])

stop()  // stops autocapture
```

- `.screens`: a `screen` event when a UIKit view controller appears, named after its class without
  module or generic arguments (`CheckoutViewController`). Navigation, tab bar, page and split view
  controllers, `UIHostingController` and classes outside the app bundle are skipped, so SwiftUI
  apps keep calling `screen`. `excludeScreens` applies and repeated names are skipped.
- `.lifecycle`: `app_installed {version, build}` or `app_updated {version, build, previousVersion,
previousBuild}` (from `CFBundleShortVersionString` / `CFBundleVersion`), then
  `app_opened {fromBackground: false}`; later `app_backgrounded` and `app_opened {fromBackground: true}`
  from UIApplication notifications. On backgrounding it runs `background()` for you. No
  `app_installed` when the app already had Pulso state before enabling it.
- Everything needs analytics consent and follows sampling and `beforeSend`, like `track`.

## Flush and lifecycle

Events batch and flush every ~5 s while pending. Call `await pulso.background()` when the scene goes
to background (records `session_end`, rotates the session, flushes), unless lifecycle autocapture is
on. `await pulso.flush()` sends now.
UIKit: call `background()` from `sceneDidEnterBackground` / `applicationDidEnterBackground`.

## Debugging

With `debug: true`, `await pulso.inspect()` returns `session`, `user`, `sent`, `pending` and recent
events; `await pulso.simulateFlag("key", value: "v2")` overrides flags locally. `await pulso.pending`
shows the queue length. Swift has no visual debugger panel.
