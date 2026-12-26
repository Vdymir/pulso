---
title: Platform SDKs
description: Choose a Pulso SDK for web, mobile or Node.js and share a typed tracking plan across platforms.
head:
  - tag: title
    content: "SDKs for iOS, Android, Flutter, React Native and web | Pulso"
---

Choose an integration. Use separate public keys for testing and production.

- [Web, React Native, Expo, Node.js](/docs/reference/sdk/)
- [SwiftUI](https://github.com/Vdymir/pulso/tree/main/examples/swiftui) · Add the package `https://github.com/Vdymir/pulso` in Xcode, from version 0.9.0.
- [Android Compose](https://github.com/Vdymir/pulso/tree/main/examples/android-compose) · Include sdks/kotlin as a composite Gradle build.
- [Flutter](https://github.com/Vdymir/pulso/tree/main/examples/flutter) · Add sdks/flutter as a path dependency.
- [Kotlin Multiplatform](https://github.com/Vdymir/pulso/tree/main/sdks/kotlin-multiplatform) · JVM / iOS

## Typed events

Define the same event names and required properties in `protocol/events.json`. Generate and check the helpers from the repository root.

```sh
bun protocol/events.mjs
bun protocol/events.mjs --check
```

The generator warns about reserved names such as `campaign_open` or `app_opened`, about props that ingest drops from them and about incompatible types, without changing the generated files. Add `--strict` to turn those warnings into a failure.

[Protocol v1](https://github.com/Vdymir/pulso/tree/main/protocol) · [OpenAPI](https://github.com/Vdymir/pulso/blob/main/protocol/openapi.yaml)
