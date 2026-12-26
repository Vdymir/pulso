---
title: SDK por plataforma
description: Elige un SDK de Pulso para web, móvil o Node.js y comparte un plan de eventos tipados entre plataformas.
head:
  - tag: title
    content: "SDK para iOS, Android, Flutter, React Native y web | Pulso"
---

Elige una integración. Usa claves públicas distintas para pruebas y producción.

- [Web, React Native, Expo, Node.js](/es/docs/reference/sdk/)
- [SwiftUI](https://github.com/Vdymir/pulso/tree/main/examples/swiftui) · Añade el paquete `https://github.com/Vdymir/pulso` en Xcode, desde la versión 0.9.0.
- [Android Compose](https://github.com/Vdymir/pulso/tree/main/examples/android-compose) · Incluye sdks/kotlin como compilación compuesta de Gradle.
- [Flutter](https://github.com/Vdymir/pulso/tree/main/examples/flutter) · Añade sdks/flutter como dependencia local.
- [Kotlin Multiplatform](https://github.com/Vdymir/pulso/tree/main/sdks/kotlin-multiplatform) · JVM / iOS

## Eventos tipados

Define los mismos nombres y propiedades obligatorias en `protocol/events.json`. Genera y valida los archivos desde la raíz del repositorio.

```sh
bun protocol/events.mjs
bun protocol/events.mjs --check
```

El generador avisa de nombres reservados como `campaign_open` o `app_opened`, de las propiedades que la ingesta descarta en ellos y de los tipos incompatibles, sin cambiar los archivos generados. Añade `--strict` para que esos avisos hagan fallar el comando.

[Protocol v1](https://github.com/Vdymir/pulso/tree/main/protocol) · [OpenAPI](https://github.com/Vdymir/pulso/blob/main/protocol/openapi.yaml)
