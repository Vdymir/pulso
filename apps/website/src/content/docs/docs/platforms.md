---
title: Platform SDKs
description: Choose a Pulso SDK for web, mobile or Node.js and share a typed tracking plan across platforms.
---

Choose a local integration. Use separate public keys for testing and production.

- [Web, React Native, Expo, Node.js](/docs/reference/sdk/)
- [SwiftUI](https://github.com/Vdymir/pulso/tree/main/examples/swiftui) · Add sdks/swift as a local Swift package.
- [Android Compose](https://github.com/Vdymir/pulso/tree/main/examples/android-compose) · Include sdks/kotlin as a composite Gradle build.
- [Flutter](https://github.com/Vdymir/pulso/tree/main/examples/flutter) · Add sdks/flutter as a path dependency.
- [Kotlin Multiplatform](https://github.com/Vdymir/pulso/tree/main/sdks/kotlin-multiplatform) · JVM / iOS

## Typed events

Define the same event names and required properties in `protocol/events.json`. Generate and check the helpers from the repository root.

```sh
bun protocol/events.mjs
bun protocol/events.mjs --check
```

[Protocol v1](https://github.com/Vdymir/pulso/tree/main/protocol) · [OpenAPI](https://github.com/Vdymir/pulso/blob/main/protocol/openapi.yaml)
