# Actualizaciones OTA para Expo

[English](ota.md) · Español

Pulso es una alternativa de código abierto a EAS Update para distribuir JavaScript y recursos desde tu servidor. Tú gestionas el alojamiento, el tráfico y las claves de firma.

Las apps usan la biblioteca oficial [`expo-updates`](https://docs.expo.dev/versions/latest/sdk/updates/) sin cambios, y Pulso implementa la parte del servidor de su [protocolo](../protocol/ota.md). Tu máquina o tu CI firma cada actualización, y las apps rechazan lo que tu clave no firmó, aunque alguien tome el control del servidor.

Las actualizaciones son independientes del resto de Pulso. Funcionan sin el SDK de Pulso, no dependen del consentimiento de analítica porque no recogen nada, y están desactivadas hasta que las activas en una app.

**Una actualización no puede cambiar código nativo.** Una biblioteca nativa, un permiso, un icono o una versión de Expo SDK nuevos necesitan otra build. La versión de runtime es lo que evita que una actualización llegue a builds que no pueden ejecutarla, así que lee [Versiones de runtime](#versiones-de-runtime) antes de tu primera publicación.

## Configura una app

Necesitas un servidor Pulso accesible por HTTPS desde los teléfonos, con `PUBLIC_URL` en su dirección definitiva, y un proyecto de Expo. Ejecuta estos pasos en el proyecto.

### 1. Crea la clave de firma

```sh
npx expo install expo-updates
npx expo-updates codesigning:generate \
  --key-output-directory ../keys \
  --certificate-output-directory certs \
  --certificate-validity-duration-years 10 \
  --certificate-common-name "Tu empresa"
npx expo-updates codesigning:configure \
  --certificate-input-directory certs --key-input-directory ../keys
```

Guarda en el repositorio `certs/certificate.pem`, que es público y va dentro de la app. **Nunca guardes ahí `../keys/private-key.pem`.** Tenla en un gestor de contraseñas o en los secretos de tu CI, con una copia: sin ella no puedes actualizar las builds que ya distribuiste. Usa una clave distinta en cada app.

### 2. Configura la app

Pulso usa el ID de la app, que está en **Ajustes** en el dashboard. Añade a la configuración la URL de actualizaciones, el canal y una versión de runtime. En [examples/expo-ota](../examples/expo-ota/app.json) hay una completa.

```json
{
  "expo": {
    "runtimeVersion": "1.0.0",
    "updates": {
      "url": "https://pulso.example.invalid/v1/updates/APP_ID",
      "requestHeaders": { "expo-channel-name": "production" },
      "codeSigningCertificate": "./certs/certificate.pem",
      "codeSigningMetadata": { "keyid": "main", "alg": "rsa-v1_5-sha256" }
    }
  }
}
```

### 3. Activa las actualizaciones

Activar las actualizaciones y registrar el certificado decide de quién las aceptan tus apps, así que requiere un token de API con el alcance `manage`. Créalo en **Acceso**, limitado a esta app. También permite cambiar y borrar la app: ponle una caducidad corta y revócalo al terminar. Para publicar, usa un token que [solo pueda publicar](#publica-desde-ci).

```sh
export PULSO_API_TOKEN=pat_…
npx @vdymirlabs/pulso-cli ota enable --endpoint https://pulso.example.invalid --app APP_ID --lang es
```

Solo envía el certificado público de la configuración y muestra la `updates.url` que debe tener la app.

### 4. Haz la primera build nativa

La URL, el canal, el certificado y la versión de runtime forman parte de la app nativa. Haz una build nueva con `npx expo run:ios --configuration Release`, `npx expo run:android --variant release`, EAS Build o tu proceso habitual, y distribúyela. Si guardas las carpetas `ios` y `android` en tu repositorio, ejecuta antes `npx expo prebuild` o define en ellas los mismos valores.

Las builds anteriores a este paso nunca reciben actualizaciones. Tampoco Expo Go ni las builds de desarrollo conectadas a Metro.

## Publica una actualización

Exporta y publica seguido, desde el mismo commit, para que la configuración y el bundle coincidan:

```sh
npx expo export --platform ios --platform android
npx @vdymirlabs/pulso-cli ota publish --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --private-key ../keys/private-key.pem --message "Corrige el botón de pago" --lang es
```

La CLI lee el export de `dist`, toma del proyecto la versión de runtime y la configuración pública, sube los archivos que el servidor no tiene, firma un manifiesto por plataforma y los publica juntos. O cambian las dos plataformas o no cambia ninguna. Añade `--dry-run` para ver qué haría, o `--platform ios` para publicar solo una. `--project` indica un proyecto en otra carpeta, y `--runtime-version` sustituye la versión calculada.

De forma predeterminada, una app busca actualizaciones al arrancar, las descarga en segundo plano y las ejecuta en el siguiente arranque. Para comprobarlo, cierra la app, ábrela dos veces y mira `Updates.updateId`. `Updates.checkForUpdateAsync()`, `Updates.fetchUpdateAsync()` y `Updates.reloadAsync()` lo hacen cuando tú quieras.

Si usas Pulso para los errores, exporta con `--source-maps` y sube cada mapa con el ID que `ota publish` mostró para su plataforma como versión: consulta [los source maps](integrations.es.md).

Para revisar antes un export, sin publicarlo, ejecuta [`pulso ota validate`](ota-validate.es.md). Mira la firma, los archivos, la versión de runtime, el commit, a qué podrías volver y los resultados de tus pruebas.

Para ofrecer antes una actualización al 5 % de las instalaciones, y decidir cada paso, añade `--rollout 5`: consulta la [distribución gradual](ota-rollouts.es.md).

## Deshaz una actualización

```sh
npx @vdymirlabs/pulso-cli ota list --endpoint https://pulso.example.invalid --app APP_ID --platform ios
npx @vdymirlabs/pulso-cli ota rollback --endpoint https://pulso.example.invalid --app APP_ID \
  --to UPDATE_ID --private-key ../keys/private-key.pem
```

`list` marca con `*` lo que reciben ahora todos en cada canal, plataforma y versión de runtime. Las apps solo pasan a actualizaciones más nuevas, así que un rollback vuelve a publicar el contenido de una anterior con ID, hora y firma nuevos, para el mismo canal, plataforma y versión de runtime. Ejecútalo una vez por plataforma.

El bundle incluido en la build nativa no está en esa lista. Para volver a él, ve al commit de esa build, expórtalo y publícalo. Hazlo una vez después de cada versión si quieres que `rollback` siempre tenga un destino seguro.

## Mira las actualizaciones en el dashboard

**Configuración → Actualizaciones OTA** muestra, para una app:

- **Qué reciben ahora las apps**: la actualización más reciente para todos en cada canal, plataforma y versión de runtime. Tras rotar la clave, las builds con la anterior tienen su propia fila.
- **Distribución gradual**: las actualizaciones que solo se ofrecen a [parte de las instalaciones](ota-rollouts.es.md), con los controles para avanzar, pausar o cancelar.
- **Pausas automáticas**: desactivadas de forma predeterminada. Permiten que Pulso [pause](ota-policies.es.md) las distribuciones de un canal si se demuestra que una actualización va peor, y muestran qué decidió.
- **Historial**: todo lo publicado, con su mensaje y las vueltas atrás. Los filtros por plataforma, canal y runtime se aplican a las dos listas.
- **Volver a esta**: prepara el comando `ota rollback` de una actualización anterior. Lo ejecutas tú donde esté tu clave. El dashboard nunca pide una clave privada, y Pulso no puede firmar ni publicar nada por su cuenta.
- **Vistas usándola**: la parte de las personas que usa cada actualización, cuando Pulso puede medirlo.

**Pulso no cuenta instalaciones ni descargas.** Las peticiones de actualizaciones no dicen de quién son, y la mayoría viene de builds que ya la tienen. La cifra sale de los [datos de rendimiento](performance.es.md) que el SDK de Pulso envía con consentimiento, cuyo `updateId` dice qué actualización se estaba usando. Abarca a las personas medidas en esa plataforma durante el periodo, cada una en la última que usó. Faltan quienes no dieron su consentimiento, así que léela como una muestra: indica si una actualización está llegando, no cuántas personas la tienen. Sin esos datos, el dashboard dice **Sin medir** en lugar de cero.

## Canales

Una build solo recibe actualizaciones de su canal, y todas deben indicar uno. Usa, por ejemplo, `preview` para quienes prueban la app y `production` para las tiendas, y define `expo-channel-name` con una variable de entorno en `app.config.js`. Para llevar un export probado de uno a otro sin exportar otra vez, usa [`pulso ota promote`](ota-promote.es.md).

## Versiones de runtime

Una build solo recibe actualizaciones con exactamente su versión de runtime. Elige una política que cambie cada vez que cambie el código nativo:

Si conservas las carpetas nativas, usa un valor explícito como `"1.0.0"` en la configuración de Expo y en los proyectos nativos. Cámbialo con cada cambio nativo. Expo puede rechazar las políticas automáticas en proyectos bare.

- `{ "policy": "appVersion" }` usa `version`. Súbela con cada cambio nativo.
- `{ "policy": "fingerprint" }` la calcula a partir de las dependencias y la configuración nativas, así que no se te puede olvidar.

Una versión de runtime equivocada puede cerrar la app al arrancar. Pulso no puede detectarlo, porque el servidor solo ve el JavaScript. Prueba antes cada actualización en una build real con un canal de pruebas.

## Publica desde CI

Crea un token en **Acceso** con **OTA en CI**, el alcance `ota`, para esta app. Permite publicar, listar, volver atrás y cambiar la distribución en las apps que elijas, y nada más: no puede leer informes, activar ni desactivar las actualizaciones, cambiar el certificado ni llegar a otra app. Pulso no deja crear uno para todas las apps. Quien lo robe no puede publicar sin tu clave, pero sí llenar el disco de archivos o mover una distribución abierta, así que revócalo si se filtra.

Guarda la clave privada y el token de API como secretos separados. Escribe la clave en un archivo temporal y bórralo al final:

```yaml
- run: npx expo export --platform ios --platform android
- run: |
    trap 'rm -f "$RUNNER_TEMP/ota.pem"' EXIT
    (umask 077 && printf '%s\n' "$OTA_PRIVATE_KEY" > "$RUNNER_TEMP/ota.pem")
    npx @vdymirlabs/pulso-cli ota publish --endpoint https://pulso.example.invalid --app APP_ID \
      --channel production --private-key "$RUNNER_TEMP/ota.pem" --message "$GITHUB_SHA"
  env:
    OTA_PRIVATE_KEY: ${{ secrets.OTA_PRIVATE_KEY }}
    PULSO_API_TOKEN: ${{ secrets.PULSO_API_TOKEN }}
```

Para probar y [validar el export](ota-validate.es.md#en-ci) antes de este paso, parte del workflow de [examples/expo-ota](../examples/expo-ota/.github/workflows/ota-validate.yml).

## En producción

- **Almacenamiento.** La base de datos guarda los manifiestos firmados, y los archivos están en `PULSO_OTA_DIR`: de forma predeterminada, la carpeta `ota` junto a la base, `/data/ota` en Docker, dentro del mismo volumen. Cada archivo se guarda una vez por app, con su SHA-256 como nombre, y nunca cambia. Pulso solo los borra con su app, porque una app instalada puede pedir cualquiera en cualquier momento, así que vigila el espacio en disco. `GET /api/apps/APP_ID/ota` devuelve el total en `stored`.
- **Copias de seguridad.** Las [copias programadas](https://pulso.vdymirlabs.com/es/docs/deploy/#copias-de-seguridad) de Pulso incluyen los archivos, en una carpeta `pulso-ota-files` que comparten todas junto a las bases, y al restaurar se recuperan. Lleva esa carpeta cuando copies las copias a otro sitio. Nunca incluyen tu clave privada, porque Pulso no la tiene: guarda tú una copia. Si el servidor pierde un archivo, **Seguridad** marca la última copia como incompleta. Vuelve a publicar ese export para subir lo que falta.
- **Dirección.** Las builds instaladas conservan `updates.url` para siempre y los manifiestos firmados contienen URLs absolutas. Conserva el dominio. Si tienes que cambiarlo, mantén la dirección anterior hasta que ninguna build la use, cambia `PUBLIC_URL` y vuelve a publicar.
- **Proxy inverso.** Permite cuerpos de 100 MB, el archivo más grande. Una CDN puede guardar en caché `/v1/updates/*/assets/*`, pero debe respetar el `private, max-age=0` de la actualización.
- **Desactivación.** `pulso ota disable` detiene toda la entrega al instante. Las apps siguen con la actualización que tienen. `enable` lo recupera todo.

## Rota la clave

Antes de que caduque el certificado, o si se filtra la clave, crea otra en una carpeta distinta, define un `keyid` nuevo como `main-2` en `codeSigningMetadata`, ejecuta otra vez `ota enable` y haz una build nativa nueva. Cada build solo recibe actualizaciones firmadas con su propia clave. Para actualizar también las anteriores, publica desde un checkout que conserve su certificado, con la clave antigua.

Una clave filtrada no basta para publicar: también hace falta un token con el alcance `ota` o `manage`. Revoca los tokens en **Acceso** y deja de usar la clave en cuanto salga la build nueva.

## Privacidad y límites

Pulso no guarda nada de los dispositivos que piden actualizaciones: ni dirección, ni ID, ni recuento. Una [distribución gradual](ota-rollouts.es.md#cómo-se-elige-el-grupo) usa el ID aleatorio que envía `expo-updates` solo mientras responde. El registro de actividad guarda quién publicó qué. Cualquiera que conozca el ID de la app puede descargar sus actualizaciones, igual que podría descomprimir la app, así que nunca pongas secretos en el bundle ni en la configuración pública.

- Archivos de hasta 100 MB, manifiestos de hasta 1 MB y 5000 archivos por actualización.
- Solo actualizaciones firmadas con claves RSA de 2048 bits o más, las que crea `expo-updates`.
- Todavía no hay parches binarios ni vuelta al bundle incluido mediante directiva.

## Si una app no se actualiza

| Síntoma                          | Qué comprobar                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| HTTP 404 en `updates.url`        | El ID de la app, y que ejecutaste `ota enable`                                                         |
| HTTP 400                         | La build no tiene `expo-channel-name`                                                                  |
| HTTP 204, sin actualización      | `ota list` muestra una con el mismo canal, plataforma, versión de runtime e ID de clave que la build   |
| Solo la reciben algunas          | `ota list` la muestra como gradual. Consulta la [distribución gradual](ota-rollouts.es.md)             |
| Se descarga, pero no cambia nada | La actualización debe ser más nueva que la build nativa. Abre la app dos veces                         |
| Errores de firma en el registro  | La build incluye otro certificado u otro `keyid`. `Updates.readLogEntriesAsync()` devuelve el registro |

```sh
curl -i https://pulso.example.invalid/v1/updates/APP_ID \
  -H 'expo-protocol-version: 1' -H 'expo-platform: ios' \
  -H 'expo-runtime-version: 1.0.0' -H 'expo-channel-name: production'
```
