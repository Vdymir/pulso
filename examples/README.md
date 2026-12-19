# Run the samples

Replace pk_demo and https://example.invalid with a test app public key and reachable HTTPS endpoint. Tap the button and check Live for demo_tap. Never put an administrator or API token in a client.

- SwiftUI on macOS: run `swift run --package-path examples/swiftui`.
- Android Compose: from examples/android-compose use Gradle 9.4.1, Android SDK 36 and JDK 17 to run `gradle assembleDebug`. The included build resolves the local Kotlin SDK.
- Flutter: from examples/flutter run `flutter create --platforms=android,ios --project-name pulso_demo --no-pub .` once to generate missing runners, then `flutter pub get` and `flutter run`. Preserve lib/main.dart and pubspec.yaml. Add INTERNET permission to the Android release manifest.
- Expo Router: install the local packages as described in [the integration guide](../docs/integrations.md) and copy the two routes from expo into the app directory of an empty Expo Router project.
