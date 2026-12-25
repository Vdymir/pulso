# Simbolización nativa

Pulso resuelve en el servidor los stacks ofuscados de Android, los frames nativos de Apple y Android y los frames de Dart de Flutter con las herramientas oficiales de cada plataforma, al abrir una incidencia. Siempre conserva el stack que envió el SDK: el panel muestra el stack resuelto y, en **Traza original**, el original. Cada archivo de depuración solo se usa con la build exacta de la que salió.

[English version](symbolication.md)

| Plataforma                  | Archivo de depuración                         | Se empareja por                                           | Herramienta                           |
| --------------------------- | --------------------------------------------- | --------------------------------------------------------- | ------------------------------------- |
| Android (R8)                | `mapping.txt`                                 | Versión **y** número de build del informe                 | `retrace` de R8                       |
| iOS, macOS                  | Archivo DWARF dentro de cada `.dSYM`          | UUID Mach-O de la imagen de cada frame (por arquitectura) | `llvm-symbolizer` (o `atos` en macOS) |
| Bibliotecas del NDK Android | `.so` sin strip con información de depuración | Build ID GNU de la biblioteca de cada frame               | `llvm-symbolizer`                     |
| Flutter (Dart)              | Archivos `.symbols` de `--split-debug-info`   | Build ID GNU de la línea `build_id` de la traza           | `llvm-symbolizer`                     |
| JavaScript                  | Source map (`upload-map`)                     | Release y nombre del bundle                               | Integrado                             |

## Qué debe enviar el SDK

- **Android:** el stack de Java o Kotlin (`at com.example.Foo.bar(SourceFile:12)`), `ctx.platform` = `android`, `ctx.appVersion` y `ctx.buildNumber` (el `versionCode`). Sin número de build Pulso no adivina el mapping y la incidencia indica **El informe no trae número de build**.
- **Apple:** una línea por frame con el formato nativo del protocolo, `at <imagen> + 0x<offset> {<UUID Mach-O>}`, donde el offset cuenta desde el inicio del segmento `__TEXT` de la imagen (`offsetIntoBinaryTextSegment` de MetricKit). Consulta [protocol/README.md](../protocol/README.md#native-stack-frames).
- **Bibliotecas nativas de Android:** los SDK de Android envían el hilo que falló del tombstone de un fallo nativo (Android 12+), una línea por frame, `at <biblioteca> + 0x<offset> {<build ID GNU>}`, opcionalmente seguida de ` (<función>+<offset>)`. El offset es el `rel_pc` del tombstone, ya ajustado para direcciones de retorno, así que Pulso lo busca tal cual.
- **Flutter:** el texto del `StackTrace` de Dart, que el SDK de Flutter envía tal cual. Las builds con `--split-debug-info` imprimen una traza no simbólica: una línea `build_id: '…'` y una línea `#NN abs … virt …` por frame. Pulso lee la dirección `virt` y empareja el build ID con un archivo `.symbols` subido.

## Subir archivos de depuración desde CI

Crea en **Acceso** un token de API solo con el alcance `sourcemaps`, limitado a la app, y pásalo a CI como `PULSO_API_TOKEN`. Nunca lo incluyas en la app.

```sh
# Android: después de assembleRelease o bundleRelease
npx @vdymirlabs/pulso-cli upload-mapping --endpoint https://pulso.example.invalid --app APP_ID \
  --release 1.4.0 --build 42 --file app/build/outputs/mapping/release/mapping.txt

# Apple: un .dSYM, una carpeta con varios (como MyApp.xcarchive/dSYMs) o un archivo DWARF
npx @vdymirlabs/pulso-cli upload-dsym --endpoint https://pulso.example.invalid --app APP_ID \
  --file build/MyApp.xcarchive/dSYMs

# NDK de Android y Flutter: un archivo ELF o una carpeta donde se buscan archivos ELF de forma recursiva
flutter build apk --release --obfuscate --split-debug-info=build/symbols
npx @vdymirlabs/pulso-cli upload-symbols --endpoint https://pulso.example.invalid --app APP_ID \
  --file build/symbols
```

Volver a subir la misma build reemplaza su mapping, y el mismo UUID reemplaza su dSYM. En los archivos ELF la clave es el build ID GNU: volver a subir una biblioteca con el mismo build ID la reemplaza, así que sube la copia sin strip (por ejemplo, de `app/build/intermediates/merged_native_libs/release/out/lib`), no la del APK. Un archivo sin información de depuración se acepta y se indica como `sin información de depuración`, pero no resuelve líneas. Los dSYM universales se separan por arquitectura. **Ajustes → Archivos de depuración nativos** lista lo guardado y los miembros con el permiso `sourcemaps` pueden eliminar archivos. Las subidas y los borrados aparecen en el registro de auditoría del Centro de seguridad.

La API HTTP que usa la CLI:

| Método y ruta                                           | Cuerpo                                               |
| ------------------------------------------------------- | ---------------------------------------------------- |
| `PUT /api/apps/:appId/debug-files/r8?release=…&build=…` | `mapping.txt` como texto, hasta 200 MB               |
| `PUT /api/apps/:appId/debug-files/dsym?name=…`          | Archivo DWARF en bytes, hasta 500 MB                 |
| `PUT /api/apps/:appId/debug-files/elf?name=…`           | Archivo ELF con build ID GNU, en bytes, hasta 500 MB |
| `GET /api/apps/:appId/debug-files`                      | Lista los archivos y las herramientas del servidor   |
| `DELETE /api/apps/:appId/debug-files/:id`               | Elimina un archivo                                   |

## Herramientas del servidor

La imagen Docker por defecto es pequeña y no las incluye, así que los stacks nativos se quedan como llegaron y las incidencias indican **El servidor no puede ejecutar las herramientas**. La imagen `native` añade `llvm-symbolizer` y el jar oficial de R8 comprobado con su SHA-256:

```sh
PULSO_IMAGE=ghcr.io/vdymir/pulso:latest-native docker compose up -d
# o, desde una copia del repositorio: PULSO_IMAGE_TARGET=native docker compose up -d --build
```

Fuera de Docker, el servidor busca las herramientas al arrancar y registra lo que encontró:

| Variable                 | Uso                                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `PULSO_RETRACE`          | Ruta a un ejecutable `retrace`, como `cmdline-tools/latest/bin/retrace` del SDK de Android            |
| `PULSO_R8_JAR`           | Ruta a un `r8.jar`, que se ejecuta con `PULSO_JAVA` o con `java` del `PATH`                           |
| `PULSO_SYMBOLIZER`       | Ruta a `llvm-symbolizer` o `atos`. Por defecto `llvm-symbolizer` y, en macOS, `atos`                  |
| `PULSO_SWIFT_DEMANGLE`   | `swift-demangle` opcional para nombres de Swift tras `llvm-symbolizer`                                |
| `PULSO_SYMBOL_CACHE_DIR` | Directorio privado para los archivos que leen las herramientas. Por defecto, uno temporal por proceso |

Las herramientas se ejecutan sin shell, como mucho dos a la vez y con un límite de 20 segundos. El stack se pasa por la entrada estándar. El resultado se guarda por error y se recalcula tras una subida o un borrado; los fallos se reintentan en la siguiente visita.

## Limitaciones

- Las incidencias se agrupan por los frames tal como llegan. Los nombres ofuscados y los offsets nativos cambian entre builds, así que el mismo fallo en dos builds puede abrir dos incidencias. En los stacks nativos de Apple y Android se usa el primer frame fuera de las bibliotecas del sistema. Las trazas de Dart de builds con `--split-debug-info` no tienen un frame legible, así que se agrupan por tipo y mensaje de la excepción.
- Solo se simboliza el último evento de una incidencia, al abrirla. Las alertas, MCP y las exportaciones llevan el stack original.
- Las bibliotecas del sistema no tienen dSYM ni símbolos y se quedan como `imagen + offset`; la incidencia las lista.
- `llvm-symbolizer` no traduce nombres de Swift salvo que haya `swift-demangle`. `atos` sí lo hace.
- Con `--obfuscate` se resuelven los frames de Dart, pero los nombres de tipo y los mensajes de las excepciones siguen ofuscados.
- Los frames de los fallos nativos de Android salen del tombstone que guardan Android 12 y posteriores. En Android 11 esos fallos llegan sin stack.
