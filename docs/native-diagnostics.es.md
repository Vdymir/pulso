# ANR, bloqueos y pilas nativas

Cada SDK nativo reenvía lo que el sistema operativo registró sobre ejecuciones anteriores: cierres, ANR de Android (la app no responde) y bloqueos en Apple. Los informes dependen del mismo permiso de **fallos** que el resto de errores, se envían una sola vez y nunca se asignan a la sesión ni al usuario actuales, porque pertenecen a un proceso que ya terminó. Sus pilas usan el formato de frames nativos del protocolo, así que pueden simbolizarse con el mapping de R8 o el dSYM de la build exacta.

[English version](native-diagnostics.md)

| Informe                              | Tipo                                 | Fatal | Origen                                                                                          |
| ------------------------------------ | ------------------------------------ | ----- | ----------------------------------------------------------------------------------------------- |
| Cierre en Android                    | `AndroidCrash`, `AndroidNativeCrash` | Sí    | ApplicationExitInfo, Android 11+. Fallos nativos en Android 12+: señal e hilo que falló         |
| ANR en Android                       | `ANR`                                | Sí    | ApplicationExitInfo, Android 11+: el motivo del sistema y el hilo principal del volcado del ANR |
| Bloqueo del hilo principal (Android) | `AppHang`                            | No    | `monitorHangs()` en la app en ejecución (Kotlin y KMP), con la pila del hilo bloqueado          |
| Cierre en Apple                      | `MetricKitCrash`                     | Sí    | MetricKit, iOS 14+ y macOS 12+: excepción, señal y frames del hilo que falló                    |
| Bloqueo en Apple                     | `AppHang`                            | No    | Diagnósticos de bloqueo de MetricKit: duración y frames del hilo principal                      |

## Fallos nativos en Android

En Android 12 y posteriores, Android guarda un tombstone de cada fallo nativo y lo devuelve con el registro de salida. El SDK lo lee en el siguiente arranque y solo envía:

- la señal y su código, la causa que encontró el sistema (como `null pointer dereference`) y los primeros 300 caracteres del mensaje de abort, como mensaje del error;
- los frames del hilo que falló, con el formato de frames nativos del protocolo: `at <biblioteca> + 0x<offset> {<build ID GNU>} (<función>+<offset>)`. La biblioteca es su nombre de archivo, sin la ruta de instalación.

Los registros, la memoria, los demás hilos, los mapas de memoria, los logs y los archivos abiertos del tombstone nunca se envían. Sube las bibliotecas nativas sin strip y los archivos `.symbols` de Flutter con `pulso upload-symbols` para que el servidor resuelva archivos y líneas ([Simbolización nativa](symbolication.es.md)).

Por ejemplo, un `AndroidNativeCrash` con el mensaje `SIGSEGV (SEGV_MAPERR): null pointer dereference` y este stack:

```text
  at libcheckout.so + 0x604 {dbfdf43ad8cb33430e9a822e9146121d2cce4a4f} (charge+12)
  at libcheckout.so + 0x628 {dbfdf43ad8cb33430e9a822e9146121d2cce4a4f} (pay+20)
  at libc.so + 0x552cc {1b9fecf834d610f77e641f026ca7269b} (__libc_init+116)
```

## Builds exactas

- **Android:** al ejecutar `collectNativeCrashes`, el SDK guarda la versión y el número de build en el registro de salida que Android conserva para este proceso (`setProcessStateSummary`). Así, un informe leído después de actualizar la app indica la build en la que ocurrió y no la que lo lee. Las salidas registradas antes de esta versión del SDK no traen build y no se simbolizan.
- **Apple:** los informes de MetricKit traen la versión y la build de la ejecución que los produjo, y cada frame lleva el UUID Mach-O de su imagen.
- Envía también el número de build con los eventos en vivo, para emparejar los informes del manejador de fallos de la JVM y los bloqueos:

```swift
// Swift: CFBundleShortVersionString y CFBundleVersion se leen del Info.plist.
await client.collectNativeCrashes()            // cierres y bloqueos de MetricKit
```

```kotlin
// Android
val client = Pulso("pk_demo", "https://example.invalid", filesDir,
    version = BuildConfig.VERSION_NAME, buildNumber = BuildConfig.VERSION_CODE.toString())
val uninstall = client.installCrashHandler()   // fallos de la JVM con su pila
client.collectNativeCrashes(context)           // cierres y ANR de ejecuciones anteriores
val stopHangs = client.monitorHangs()          // hilo principal bloqueado 2 s o más
```

```dart
// Flutter
final client = await Pulso.create(publicKey: 'pk_demo', endpoint: 'https://example.invalid',
    appVersion: '1.4.0', buildNumber: '42');
await client.collectNativeCrashes();           // cierres y bloqueos en iOS, cierres y ANR en Android
```

```kotlin
// Kotlin Multiplatform
val pulso = Pulso("https://example.invalid", "pk_demo", "android", restored, persist,
    appVersion = "1.4.0", buildNumber = "42", post = post)
pulso.collectNativeCrashes(context)            // androidMain; collectNativeCrashes() en iOS
val stop = pulso.monitorMainThreadHangs(worker = { block -> executor.execute(block) })
```

```ts
// React Native y Expo: pasa la build en `app` y añade nativeCrashes() de @vdymirlabs/pulso-native.
createPulso({ endpoint, publicKey, app: { version, buildNumber }, integrations: [nativeCrashes()] });
```

## Vigilancia de bloqueos en la app

`monitorHangs(thresholdMs = 2000)` (SDK de Android) y `monitorMainThreadHangs(worker, thresholdMs)` (KMP en Android) envían una comprobación al hilo principal desde un hilo en segundo plano. Si no se ha ejecutado al pasar el umbral, registran un único `AppHang` no fatal con la pila del hilo principal y esperan a que se recupere antes de volver a vigilar. No envían nada mientras el informe de fallos esté desactivado. Ambas devuelven una función para detener la vigilancia; en otras plataformas no hacen nada. `monitorHangs(thread, post, thresholdMs)` vigila cualquier hilo que ejecute trabajo enviado, como el hilo de interfaz de una app de escritorio.

En Apple los bloqueos llegan por MetricKit: los captura con menos coste que un vigilante dentro del proceso y los entrega con el siguiente informe.

## Limitaciones

- MetricKit entrega el informe de un cierre a la app unos segundos después del siguiente arranque, con la hora del cierre. Si la app se vuelve a abrir uno o dos segundos después del cierre, el informe espera al arranque siguiente. Los bloqueos pueden tardar más, hasta la entrega diaria de MetricKit, y llevan la fecha del final de su intervalo. Solo se envía el hilo que falló o se bloqueó.
- El SDK de Swift envía los informes en cuanto MetricKit los entrega, así que `collectNativeCrashes()` solo devuelve los que ya esperaban cuando se llamó. Flutter, KMP y React Native leen los informes que MetricKit ya entregó cada vez que se llama a `collectNativeCrashes()` o `nativeCrashes()`, normalmente al arrancar, así que un informe de cierre entregado después de esa llamada se envía en el arranque siguiente.
- Los diagnósticos de cierres y bloqueos de MetricKit existen desde iOS 14, pero el paquete de Swift, el plugin de Flutter y el módulo de Expo (`@vdymirlabs/pulso-native`) requieren iOS 15.
- Android solo registra salidas del proceso principal. Las trazas de ANR se recortan al hilo principal y a 10.000 caracteres. Los cierres por fallos de Java no traen pila; usa `installCrashHandler()` para los fallos de la JVM. Los cierres por fallos nativos no traen pila en Android 11.
- El vigilante de la app captura la pila cuando se supera el umbral, que puede ser después de que empezara el trabajo lento. No existe en Swift, Flutter (isolate de Dart) ni en JavaScript de React Native; ahí se usan los informes del sistema.
- Ninguno detecta todos los cierres o bloqueos. No cubren las terminaciones del sistema en segundo plano, los cierres por falta de memoria ni los del watchdog durante el arranque.
