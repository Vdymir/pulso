# Flutter (Android, iOS; Dart >= 3.5, Flutter >= 3.24)

Package `pulso_sdk` from `sdks/flutter` in the Pulso checkout. It is a Flutter plugin (Android
minSdk 24, iOS 15) whose native side reads OS crash reports. Dependencies: `http`,
`shared_preferences`.

## Install

```yaml
# pubspec.yaml
dependencies:
  flutter:
    sdk: flutter
  pulso_sdk:
    path: ../pulso/sdks/flutter # path to the Pulso checkout
```

Then `flutter pub get`. Android release builds need
`<uses-permission android:name="android.permission.INTERNET"/>` in `android/app/src/main/AndroidManifest.xml`
(debug/profile manifests usually already have it). Rebuild the app (not hot reload) after adding
the plugin so the native crash code is linked.

## Initialize once in main()

```dart
import 'package:flutter/material.dart';
import 'package:pulso_sdk/pulso_sdk.dart';

late final Pulso pulso;

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();   // required before Pulso.create
  pulso = await Pulso.create(
    publicKey: 'pk_demo',
    endpoint: 'https://example.invalid',
    appVersion: '1.4.0',
    captureUnhandled: true,                    // FlutterError.onError + PlatformDispatcher.onError
  );
  await pulso.collectNativeCrashes();          // MetricKit (iOS) / ApplicationExitInfo (Android 11+)
  runApp(MaterialApp(
    navigatorObservers: [pulso.navigatorObserver],
    home: const HomePage(),
  ));
}
```

`Pulso.create({required String publicKey, required String endpoint, String? appVersion,
http.Client? client, bool? consent, bool debug = false, Set<String> excludeScreens = const {},
Map<String, double> eventSampleRates = const {}, bool Function(Data)? beforeSend,
bool captureUnhandled = false, Set<PulsoModule>? modules,
PulsoDeployment deployment = const PulsoDeployment(), bool observe = true})` returns `Future<Pulso>` and throws
`ArgumentError` unless the key starts with `pk_` and the endpoint is https (http only for
`localhost`, `127.0.0.1`, `10.0.2.2`). `appVersion` is not detected automatically — pass it
(e.g. from `package_info_plus`) so releases and crash-free rates work.

To record the release and environment of each event, pass
`deployment: const PulsoDeployment(releaseId: 'checkout-2.4.0', environment: 'production')`.
Leave out what the app cannot know, such as the `deploymentId` of a store binary. Never guess it.

For an app that only wants part of Pulso, pass `modules`, for example `modules: {PulsoModule.errors}`: the
rest records and requests nothing. Values: `errors`, `analytics`, `performance`, `flags`, `feedback` and
`sessions` (crash-free rates without analytics).

## Screens

`pulso.navigatorObserver` (a `PulsoNavigatorObserver`) records a screen view on push, pop and
replace — only for routes with a `RouteSettings.name` (named routes, or
`MaterialPageRoute(settings: const RouteSettings(name: '/settings'), ...)`). With go_router pass it
to `GoRouter(observers: [pulso.navigatorObserver], ...)` and give routes names. Query strings are
stripped; numeric/UUID segments become `[id]`. Manual: `pulso.screen('Settings')`.

## Events

```dart
pulso.track('purchase_tapped', {'variant': 'v2'});
pulso.setSuperProperties({'theme': 'dark'});
pulso.markAppReady();
```

Typed helpers (generated `events.dart`, an extension on `Pulso`):
`pulso.track_purchase_completed(p_product: 'premium', p_price: 9.99);`

## Consent

```dart
pulso = await Pulso.create(publicKey: 'pk_demo', endpoint: url, consent: false); // all off
pulso.configureConsent(analytics: true, crashes: true, performance: false);
pulso.setConsent(true);
final current = pulso.consent; // {'analytics': …, 'crashes': …, 'performance': …}
```

Consent persists in SharedPreferences (default: all granted). Revoking analytics clears queued
analytics events, feedback and identity.

## Identity and flags

```dart
pulso.identify(user.id, {'plan': 'pro'});
await pulso.refreshFlags();            // identify does not fetch flags
final variant = pulso.flag<String>('new-paywall', 'control');
final arm = pulso.experiment('paywall_v2');   // tracks experiment_exposure
pulso.changes.listen((_) => setState(() {})); // flag/identity/consent changes
pulso.reset();                         // logout
```

## Errors and performance

```dart
pulso.addBreadcrumb('ui', 'Tapped pay', {'step': 2});
try { await pay(); } catch (e, stack) { pulso.captureException(e, stack); }
pulso.captureMessage('Unexpected state');
final end = pulso.startSpan('load_feed'); end();
final items = await pulso.measure('sync', () => api.sync());
pulso.metric('feed.items', 42, unit: 'count');
pulso.setTracePropagationTargets(['https://api.example.invalid']); // traceparent only here
final http = PulsoHttpClient(pulso); // every request becomes an http.request span
final load = pulso.startScreenLoad('Checkout');
await http.get(Uri.parse('https://api.example.invalid/cart'));
load.end();
```

With `observe: true` (default) the client also records slow frames (`frames.slow`).

## Surveys

Headless: Pulso delivers the questions and records outcomes, the app draws the UI. Needs analytics
consent; without it `surveys()` is empty, listeners never fire and outcomes are ignored.

```dart
// Surveys with a trigger open after the app tracks that event, once per process.
final remove = pulso.onSurvey((survey) => showSurveySheet(survey));
final available = await pulso.surveys(); // cached 5 minutes; includes surveys without trigger
await pulso.surveyShown(survey.id);      // still offered later
await pulso.dismissSurvey(survey.id);    // never offered again
await pulso.completeSurvey(survey.id, {'nps': 9, 'uses': ['Charts'], 'why': 'Fast'});
remove();
```

`PulsoSurvey` has `id`, `name`, `trigger` and `questions`; each `PulsoSurveyQuestion` has `id`,
`type` (`PulsoSurveyQuestionType.rating` 1-5, `nps` 0-10, `single`, `multiple`, `text`),
`prompt`, `required`, `choices` and optional `lowLabel`/`highLabel`. Answer an int for rating and
nps, a String for single and text, and a list of strings for multiple. Outcomes are persisted and
retried like feedback (`pendingSurveyResponses`).

Optional ready-made form (`docs/survey-ui-flutter.md`), only if the app has no survey design of its
own. It records shown once, checks required questions and completes or dismisses through the client,
so consent still applies. Labels follow the app locale (English or Spanish) or the app's own texts.

```dart
import 'package:pulso_sdk/survey_ui.dart';

MaterialApp(home: PulsoSurveys(client: pulso, child: const HomeScreen())); // triggered surveys in a sheet
final outcome = await showPulsoSurvey(context, client: pulso, survey: survey); // closing = dismissed
```

## Crashes

- `captureUnhandled: true` installs `FlutterError.onError` and `PlatformDispatcher.instance.onError`
  handlers that report Dart errors and then call the previous handlers. If you set your own handlers,
  set them before `Pulso.create` so Pulso chains to them.
- `await pulso.collectNativeCrashes()` reads MetricKit on iOS and ApplicationExitInfo on Android 11+
  through the bundled plugin; returns the number forwarded (0 on web, without the plugin, or without
  crash consent). Reports are forwarded once and not attributed to a user/session. Call it once at
  startup. It includes Android ANRs and iOS MetricKit hangs. Pass `appVersion` and `buildNumber` to
  `Pulso.create` so reports match the exact build.

## Flush and lifecycle

With `observe: true` the client listens to app lifecycle: on `paused` it records `session_end`,
rotates the session and flushes. Events also flush on a timer. `await pulso.flush()` sends now.
`pulso.close()` only when the client is no longer needed (removes observers and handlers).

## Autocapture (opt-in)

Off by default. Screens already come from `navigatorObserver`; `enableAutocapture` adds lifecycle:

```dart
final stop = pulso.enableAutocapture();  // after Pulso.create, once at launch
stop();                                  // stops autocapture
```

It sends `app_installed {version, build}` or `app_updated {version, build, previousVersion,
previousBuild}` (from `appVersion` and `buildNumber`, skipped when `appVersion` is null), then
`app_opened {fromBackground: false}`; later `app_backgrounded` on `paused` and
`app_opened {fromBackground: true}` on the next `resumed`, and it ends the session on backgrounding
even with `observe: false`. No `app_installed` when the app already had Pulso state. Everything needs
analytics consent and follows sampling and `beforeSend`, like `track`.

## Feedback and debugging

`await pulso.reportBug('Button does nothing')`, `await pulso.requestFeature('Dark mode')`,
`await pulso.feedback(message, kind: 'other')`. With `debug: true`, `pulso.inspect()` returns the
session, user, sent, pending and recent events; `pulso.simulateFlag('key', 'v2')` overrides a flag.
