# Run the samples

Replace pk_demo and https://example.invalid with a test app public key and reachable HTTPS endpoint. Tap the button and check Live for demo_tap. Never put an administrator or API token in a client.

**Android surveys.** The Compose sample includes the [optional survey UI](../docs/survey-ui-compose.md) alongside the local Kotlin SDK. It uses `safeDrawingPadding()` to keep controls clear of system bars on Android 15 and later. **Complete checkout** tracks `checkout_completed` and opens a survey with that trigger. **Show a survey** opens the first survey without a trigger.

For campaign attribution, open a configured app link with `?utm_source=newsletter&utm_medium=email`. The samples use SwiftUI open URLs, the Android launch intent, the Expo initial URL and the Flutter base URI (web). On mobile Flutter, pass the URI from your deep link handler instead. See [attribution](../docs/attribution.md).

- SwiftUI on macOS: run `swift run --package-path examples/swiftui`. **Complete checkout** tracks `checkout_completed`, which opens an active survey with that trigger in the ready-made form, and **Give feedback** opens the first survey without a trigger. See [Survey UI for SwiftUI](../docs/survey-ui-swift.md).
- Android Compose: with Android SDK 36 and JDK 17, run `sdks/kotlin/gradlew -p examples/android-compose assembleDebug` from the repository root. The included build resolves the local Kotlin SDK, and both use the SDK's Gradle wrapper.
- Flutter: from examples/flutter run `flutter create --platforms=android,ios --project-name pulso_demo --no-pub .` once to generate missing runners, then `flutter pub get` and `flutter run`. Preserve lib/main.dart and pubspec.yaml. Add INTERNET permission to the Android release manifest.
- React on the web (survey UI): from the repository root run `bun install`, `bun run --filter @vdymirlabs/pulso build` and `bun run --filter @vdymirlabs/pulso-example-react-web dev`, then open the printed URL. Accept analytics and select **Complete checkout** to open a survey whose trigger is `checkout_completed`. See [survey UI for React](../docs/survey-ui-react.md).
- Expo Router: install the packages as described in [the integration guide](../docs/integrations.md) and copy the two routes from expo into the app directory of an empty Expo Router project.
- Expo OTA updates: create an app with `npx create-expo-app@latest --template blank-typescript`, run `npx expo install expo-updates` in it and copy the two files from expo-ota over it. Replace APP_ID and the endpoint, then follow [the guide](../docs/ota.md) to create the signing key, make a Release build and publish a change. It does not use the Pulso SDK. `.github/workflows/ota-validate.yml` tests and [validates](../docs/ota-validate.md) each export in GitHub Actions, and publishes nothing.

**Flutter surveys.** **Complete checkout** tracks `checkout_completed`, which opens an active survey with that trigger in the ready-made form, and **Give feedback** opens the first survey without a trigger. See [Survey UI for Flutter](../docs/survey-ui-flutter.md).
