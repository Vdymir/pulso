# Valida una actualización OTA de Expo

[English](ota-validate.md) · Español · [Actualizaciones OTA de Expo](ota.es.md) · [Registro de versiones](release-registry.es.md)

`pulso ota validate` revisa un export de Expo antes de publicarlo: que las builds puedan ejecutarlo, que acepten su firma, que ningún archivo esté dañado, de qué commit es, si podrías volver atrás y qué pruebas pasaron con él. Lee el proyecto, el export y tu servidor. **Nunca publica, sube ni cambia nada**, y `ota publish` funciona igual con o sin él.

## Ejecútalo

Exporta con source maps y valida desde el mismo checkout:

```sh
export PULSO_API_TOKEN=pat_…
npx expo export --platform ios --platform android --source-maps
npx @vdymirlabs/pulso-cli ota validate --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --private-key ../keys/private-key.pem --lang es
```

El token necesita el alcance `ota`, y `releases` para leer el [registro de versiones](release-registry.es.md). Sin `--private-key` se comprueba todo menos la firma, así que puedes dejar la clave fuera de ese trabajo.

```text
APP_ID → production
Export 1bb0f9cb71b3e8a3313255aa8c027c0b4500655446837ac24a391fa58ae802b9
Commit 8f464ccac3c332167104310e84ac399df933edea

BIEN     target              https://pulso.example.invalid/v1/updates/APP_ID
BIEN     bundle ios          _expo/static/js/ios/index-b368502ec01153b3f8f9715a4fc364f4.hbc, 1.2 MB
FALTA    rollback ios        No hay una actualización anterior con otro contenido para este canal, runtime y clave. …
FALLA    e2e                 Los resultados son de otro export, 33089a4c…

No publiques. 1 con fallos, 1 sin evidencia
No se publicó ni se cambió nada.
```

| Estado  | En el JSON | Significado                                                         |
| ------- | ---------- | ------------------------------------------------------------------- |
| `BIEN`  | `pass`     | Comprobado y correcto                                               |
| `AVISO` | `warn`     | Se puede publicar, pero míralo antes                                |
| `FALLA` | `fail`     | Está mal, o contradice lo que dijiste de él                         |
| `FALTA` | `missing`  | No hay con qué comprobarlo. No es un fallo, pero tampoco un acierto |

| Código de salida | Significado                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------- |
| 0                | Nada falló y no falta evidencia, aparte de la que permitiste                              |
| 1                | No pudo validar: opciones incorrectas, sin export, sin conexión o con un token sin acceso |
| 2                | Falló al menos una comprobación                                                           |
| 3                | Nada falló, pero falta evidencia                                                          |

Acepta la evidencia que falta por su nombre, por ejemplo `--allow-missing rollback,integration`. El informe la sigue mostrando, marcada como permitida. Nunca oculta un fallo.

## Qué comprueba

| Comprobación                 | Está bien cuando                                                                                                                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `target`                     | Las actualizaciones están activadas y `updates.url` es la de esta app. Avisa si la configuración tiene otro canal                                                                                                                                              |
| `certificate`                | El certificado de la app es el que el servidor tiene para su ID de clave, y está vigente. Avisa 30 días antes de que caduque                                                                                                                                   |
| `commit`                     | El checkout está en `--commit`, o en cualquier commit sin esa opción, y los archivos versionados no tienen cambios                                                                                                                                             |
| `release`                    | La versión de `--release` está registrada con este commit y este export                                                                                                                                                                                        |
| `bundle`                     | Cada plataforma tiene su bundle, y uno de Hermes está completo: coinciden su longitud y el SHA-1 que lleva dentro                                                                                                                                              |
| `assets`                     | Todos los assets están en el export, no están vacíos, conservan el MD5 con el que Metro los nombró y caben en los límites del servidor                                                                                                                         |
| `source-map`                 | Cada bundle tiene al lado un mapa v3 plano con mappings. Avisa si es demasiado grande para `upload-map`                                                                                                                                                        |
| `runtime`                    | El proyecto da una versión de runtime válida. Avisa si `--runtime-version` es otra                                                                                                                                                                             |
| `build`                      | Un despliegue del registro tiene una build nativa con esa plataforma y versión de runtime, en este canal o sin canal                                                                                                                                           |
| `signature`                  | El certificado verifica los manifiestos de este export firmados con tu clave. Los manifiestos firmados se descartan y nunca se muestran                                                                                                                        |
| `rollback`                   | Una actualización anterior con otro contenido, del mismo canal, plataforma, versión de runtime y clave, tiene una firma válida y todos sus archivos en el servidor. Es lo que [`ota rollback`](ota.es.md#deshaz-una-actualización) necesita para volver a ella |
| `unit`, `integration`, `e2e` | Los [resultados](#resultados-de-las-pruebas) de esas pruebas pasaron con este export                                                                                                                                                                           |

Lee el export, crea los manifiestos y los firma con el mismo código que `ota publish`. `--platform`, `--dir`, `--project`, `--runtime-version`, `--certificate` y `--key-id` hacen lo mismo en los dos, así que pasa las mismas.

## El ID de un export

Los resultados de las pruebas y el registro nombran un export por su ID, un SHA-256 de los archivos que envía `ota publish`:

```sh
npx @vdymirlabs/pulso-cli ota artifact
```

No necesita servidor ni token. Copiar el export o quitarle los source maps conserva el ID, y cualquier otro cambio da uno distinto. Es el `artifactId` con el que se [registra](release-registry.es.md#exports-de-expo) el export. El [protocolo](../protocol/release-registry.md#expo-exports) explica cómo obtenerlo sin la CLI.

Para confirmar que alguien puede recibir la actualización, registra también cada build nativa que distribuyas, con su `runtimeVersion` y un despliegue. Consulta [Registra lo que compilaste](release-registry.es.md#registra-lo-que-compilaste).

## Resultados de las pruebas

Cada trabajo de pruebas escribe un JSON pequeño, y `--evidence` recibe una carpeta con ellos o un solo archivo:

```json
{
  "kind": "e2e",
  "artifactId": "1bb0f9cb71b3e8a3313255aa8c027c0b4500655446837ac24a391fa58ae802b9",
  "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
  "status": "passed",
  "platforms": ["ios"],
  "tests": 14,
  "url": "https://example.invalid/shop/actions/runs/9382716450"
}
```

- `kind` es `unit`, `integration` o `e2e`, y `status` es `passed` o `failed`. Son obligatorios, igual que `artifactId` y `commitSha`.
- `platforms` es obligatorio en `e2e`. Cada plataforma que valides necesita un resultado. Sin este campo, un resultado vale para las dos.
- `tests` es cuántas se ejecutaron. Una ejecución con `0` no demuestra nada, así que cuenta como evidencia que falta.
- `url` es un enlace `https` a la ejecución, sin usuario, parámetros ni fragmento.

Los resultados de otro export o de otro commit fallan, porque las pruebas se hicieron con otra cosa. Si la carpeta también tiene resultados de este export, solo cuentan esos.

Las pruebas unitarias y de integración suelen usar el código fuente, así que el archivo dice que el export salió del mismo commit. Un resultado E2E solo significa algo si la build probada ejecutó este export, por ejemplo tras publicarlo en un canal de pruebas: el mismo export en otro canal conserva su ID.

## Informe JSON

Con `--json`, stdout solo tiene el informe, y el legible va a stderr:

```sh
npx @vdymirlabs/pulso-cli ota validate --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --evidence evidence --json > ota-report.json
```

```json
{
  "version": 1,
  "result": "incomplete",
  "checkedAt": "2026-12-28T15:39:04.120Z",
  "app": "APP_ID",
  "channel": "production",
  "artifactId": "1bb0f9cb71b3e8a3313255aa8c027c0b4500655446837ac24a391fa58ae802b9",
  "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
  "releaseId": null,
  "platforms": [
    {
      "platform": "ios",
      "runtimeVersion": "1.0.0",
      "bundleSha256": "13e0c0d3b4a10436f3895cc277eb671a5ca9d9af679e3f882b5b43856e4716a7",
      "rollbackTo": "92cf7f32-3ffc-4ae7-b3b6-25e55e2f7c30"
    }
  ],
  "checks": [
    { "check": "release", "status": "missing", "detail": "Pass --release to compare the export with the registry" },
    { "check": "rollback", "platform": "ios", "status": "pass", "detail": "92cf7f32-…, published on 2026-12-20" }
  ]
}
```

`result` es `pass`, `fail` o `incomplete`. `status` es `pass`, `warn`, `fail` o `missing`, con `allowed: true` cuando lo aceptaste. `null` es desconocido. En tus scripts lee `check` y `status`, no `detail`, cuyo texto puede cambiar y depende de `--lang`.

El informe no contiene tokens, claves, firmas ni manifiestos. Los valores de las variables de entorno cuyo nombre parece un secreto se cambian por `***`, por si Expo muestra alguno. Sí contiene commits, direcciones y nombres de archivo de tu proyecto.

## En CI

[examples/expo-ota](../examples/expo-ota/.github/workflows/ota-validate.yml) tiene un workflow de GitHub Actions. Exporta una vez, registra la versión, ejecuta las pruebas con ese export, lo valida y guarda el informe. No publica. Para publicar después, descarga el mismo export en lugar de exportar otra vez, y [promuévelo](ota-promote.es.md) con el informe.

## Límites

- Describe el momento en que se ejecuta. Otra actualización, un certificado nuevo o un token caducado pueden cambiar el resultado antes de publicar, y `ota publish` no lee el informe. `ota promote` sí, y vuelve a comprobar el servidor.
- Un export no dice de qué commit salió. `commit` mira el checkout, y `release` y los resultados de las pruebas repiten lo que declaró CI. Quien pueda escribir esos archivos o registrar versiones puede declarar algo falso.
- La misma versión de runtime no demuestra que el código nativo sea el mismo, salvo con la política `fingerprint`. Prueba en una build real.
- El bytecode de Hermes no nombra su source map. Se relacionan por el nombre del archivo, y `validate` no sube el mapa.
- `ota rollback` no puede volver al bundle incluido en la build nativa, así que `validate` no lo cuenta como vuelta atrás.
- No descarga actualizaciones como un dispositivo. Abre una en un canal de pruebas para verla funcionar.
