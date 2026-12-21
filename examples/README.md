# Run the samples

Replace pk_demo and https://example.invalid with a test app public key and reachable HTTPS endpoint. Tap the button and check Live for demo_tap. Never put an administrator or API token in a client.

For campaign attribution, open a configured app link with `?utm_source=newsletter&utm_medium=email`. The samples use SwiftUI open URLs, the Android launch intent, the Expo initial URL and the Flutter base URI (web). On mobile Flutter, pass the URI from your deep link handler instead. See [attribution](../docs/attribution.md).

- SwiftUI on macOS: run `swift run --package-path examples/swiftui`.
- Android Compose: with Android SDK 36 and JDK 17, run `sdks/kotlin/gradlew -p examples/android-compose assembleDebug` from the repository root. The included builds resolve the local Kotlin SDK and the optional Compose survey UI ([`pulso-compose`](../docs/survey-ui-compose.md)), and all of them use the SDK's Gradle wrapper. The sample applies `safeDrawingPadding()` because target SDK 36 draws edge to edge. **Complete checkout** tracks `checkout_completed`, which opens a survey with that trigger, and **Show a survey** shows the first survey without one.
- Flutter: from examples/flutter run `flutter create --platforms=android,ios --project-name pulso_demo --no-pub .` once to generate missing runners, then `flutter pub get` and `flutter run`. Preserve lib/main.dart and pubspec.yaml. Add INTERNET permission to the Android release manifest.
- Expo Router: install the packages as described in [the integration guide](../docs/integrations.md) and copy the two routes from expo into the app directory of an empty Expo Router project.
