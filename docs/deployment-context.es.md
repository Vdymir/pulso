# Versiones, despliegues y entornos

[English](deployment-context.md) · Español · [Registro de versiones](release-registry.es.md) · [SDK por plataforma](platforms.es.md) · [Actualizaciones OTA de Expo](ota.es.md)

Dile a Pulso a qué versión y despliegue pertenece cada copia de tu app, y cada evento, error y muestra de rendimiento lo conserva. Es opcional: sin ello todo funciona como antes.

| Campo          | Qué nombra                                                                                                | Ejemplo          |
| -------------- | --------------------------------------------------------------------------------------------------------- | ---------------- |
| `releaseId`    | La versión lógica, un solo nombre para todas sus plataformas, builds y despliegues                        | `checkout-2.4.0` |
| `deploymentId` | Una publicación en un entorno. Desplegar otra vez es otro despliegue, aunque los archivos sean los mismos | `9382716450-1`   |
| `environment`  | Dónde se desplegó                                                                                         | `production`     |

La versión, el build y, en Expo, la versión de runtime, la actualización y el canal se envían aparte, como siempre. El [protocolo](../protocol/deployment-context.md) define cada campo y su equivalencia en CI y OpenTelemetry.

## Indícalo al crear el cliente

```ts
// JavaScript
createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  deployment: { releaseId: "checkout-2.4.0", deploymentId: "9382716450-1", environment: "production" },
});
```

```swift
// Swift
let client = try Pulso(
  publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!,
  deployment: PulsoDeployment(releaseId: "checkout-2.4.0", environment: "production"))
```

```kotlin
// Android
val client = Pulso("pk_demo", "https://example.invalid", filesDir,
    deployment = PulsoDeployment(releaseId = "checkout-2.4.0", environment = "production"))
```

```dart
// Flutter
final client = await Pulso.create(
    publicKey: 'pk_demo', endpoint: 'https://example.invalid',
    deployment: const PulsoDeployment(releaseId: 'checkout-2.4.0', environment: 'production'));
```

```kotlin
// Kotlin Multiplatform
val client = Pulso("https://example.invalid", "pk_demo", "ios",
    deployment = PulsoDeployment(releaseId = "checkout-2.4.0", environment = "production"), post = post)
```

`createExpoPulso`, `createClient` y `createErrors` aceptan la misma opción `deployment`.

## Envía solo lo que la app sabe

Omite lo que no sepas con seguridad. Pulso lo guarda como desconocido y nunca lo completa a partir de otro campo.

- **Las webs y los servidores** conocen los tres: cada despliegue compila o arranca su propia copia. Pásalos desde CI, por ejemplo con variables de entorno del build.
- **Las apps de las tiendas** conocen su versión. El mismo binario pasa por las pruebas y después llega a la tienda, así que un `deploymentId` escrito en él dejaría de ser cierto. Omítelo, e indica `environment` solo si cada entorno tiene su propio binario.
- **Las actualizaciones de Expo** pueden pasar de `preview` a `production` con el mismo export. Un entorno escrito en el JavaScript seguiría diciendo `preview`, así que léelo del build. El `updateId` ya nombra la actualización:

  ```ts
  createExpoPulso({
    endpoint: "https://example.invalid",
    publicKey: "pk_demo",
    // Solo si tus canales se llaman igual que tus entornos.
    deployment: { releaseId: "checkout-2.4.0", environment: Updates.channel },
  });
  ```

Se quitan los espacios de los extremos y se distinguen mayúsculas y minúsculas, así que `Production` y `production` son dos entornos. Un valor vacío, de más de 80 caracteres o con corchetes o caracteres de control se omite, no se recorta. No pongas datos personales, tokens ni URL con secretos.

`forEnvironment` sigue eligiendo la clave pública de cada entorno. No rellena `environment` por ti.

## ¿Y el commit?

No lo envíes desde la app. El commit y el hash del archivo compilado pertenecen a la versión, y CI los conoce. Regístralos desde allí, con los mismos `releaseId` y `deploymentId`, en el [registro de versiones](release-registry.es.md).

## Dónde se ve

El último caso de un error en `GET /api/apps/:appId/issues/:issueId`, y la herramienta MCP que lo lee, incluyen `release_id`, `deployment_id` y `environment`. También la [exportación de los datos de una persona](privacy.es.md). En el panel puedes [comparar dos versiones o despliegues](release-comparison.es.md) y acotar ambos por `environment`. Sus otras vistas siguen agrupando por versión de la app.

## Límites

- Los datos anteriores a la actualización del servidor, o de clientes que no envían los campos, quedan como desconocidos.
- Los crashes, ANR y bloqueos que el sistema comunica tras un reinicio llevan su propia versión y build, pero no el despliegue, porque la app pudo actualizarse entretanto. Las excepciones que el propio SDK guarda antes de que la app se cierre sí lo llevan.
- Una sesión conserva el contexto de su primer evento. Si a mitad arranca una actualización, mira cada evento.
- El feedback y las respuestas a encuestas no llevan estos campos. Tienen la sesión, si la hay.
- El entorno de una compra, sandbox o producción, viene de la tienda y es otra cosa.
- Los campos siguen el consentimiento del evento en el que viajan, y las actualizaciones de Expo funcionan sin ellos, sin consentimiento y sin el SDK.
