# Registro de versiones

[English](release-registry.md) · Español · [Versiones, despliegues y entornos](deployment-context.es.md) · [Actualizaciones OTA de Expo](ota.es.md)

Tu app puede decir en qué [versión y despliegue](deployment-context.es.md) ocurrió cada evento. El registro dice qué significan esos ID: el commit, los archivos que se compilaron y qué puso cada despliegue en cada plataforma y entorno. CI los registra, y cualquiera que pueda leer la app puede consultarlos.

Es opcional y solo guarda constancia. No publica, promueve ni revierte nada, las [actualizaciones OTA](ota.es.md) funcionan igual con él o sin él, y no contiene nada sobre personas.

| Objeto     | Uno por cada                                        | Ejemplo                                                                       |
| ---------- | --------------------------------------------------- | ----------------------------------------------------------------------------- |
| Versión    | Versión de tu código, para todas sus plataformas    | `checkout-2.4.0`, del commit `8f464cc…`                                       |
| Artefacto  | Archivo que compilaste, identificado por su SHA-256 | El IPA de la versión 2.4.0, build 241                                         |
| Despliegue | Vez que pones una versión en un entorno             | `9382716450-1`, en `production`                                               |
| Destino    | Plataforma de ese despliegue                        | iOS, build 241, o una actualización de Expo con su canal y versión de runtime |

## Crea un token para CI

En **Acceso**, crea un token con **Versiones en CI**, el alcance `releases`, para esta app. Registra y lee las versiones de las apps que elijas, y nada más: no puede leer informes, publicar actualizaciones ni borrar lo registrado. Guárdalo como secreto de CI, nunca en una app.

## Registra lo que compilaste

Registra la versión después de cada compilación, con los archivos que produjo:

```sh
API="https://pulso.example.invalid/api/apps/APP_ID"
AUTH="Authorization: Bearer $PULSO_API_TOKEN"
IPA_SHA256=$(shasum -a 256 build/Shop.ipa | cut -d ' ' -f 1)

curl -fsS "$API/releases" -H "$AUTH" -d @- <<JSON
{
  "releaseId": "checkout-2.4.0",
  "commitSha": "$GITHUB_SHA",
  "repository": "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY",
  "artifacts": [{ "artifactId": "$IPA_SHA256", "platform": "ios", "appVersion": "2.4.0", "buildNumber": "241" }]
}
JSON
```

- `releaseId` y `commitSha` son obligatorios. Usa el `releaseId` que declara la app y el commit completo.
- `artifacts` es opcional. Los trabajos que compilan otras plataformas envían la misma versión con su propio archivo, y Pulso lo añade.
- Omite lo que un archivo no tenga. Un export de Expo para iOS y Android no lleva `platform`. Su ID [no es el de un archivo](#exports-de-expo).
- En una pull request, usa el commit de la rama (`github.event.pull_request.head.sha`), porque `GITHUB_SHA` es una fusión temporal.

### Exports de Expo

Un export es una carpeta, así que la CLI le da un ID a partir de los archivos que envía. Úsalo como `artifactId`:

```sh
npx expo export --platform ios --platform android --source-maps
EXPORT_ID=$(npx @vdymirlabs/pulso-cli ota artifact)
```

[`pulso ota validate`](ota-validate.es.md) compara el export que vas a publicar con el registrado, y busca una build nativa con su versión de runtime. Para eso, registra tus builds nativas con su `runtimeVersion`.

## Registra dónde lo desplegaste

Hazlo justo después de que el despliegue termine bien, porque la hora que guarda Pulso es la de la primera petición:

```sh
curl -fsS "$API/deployments" -H "$AUTH" -d @- <<JSON
{
  "deploymentId": "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT",
  "releaseId": "checkout-2.4.0",
  "environment": "production",
  "targets": [{ "platform": "ios", "artifactId": "$IPA_SHA256" }]
}
JSON
```

Un destino con `artifactId` toma del archivo la versión, el build y la versión de runtime. Sin él, escribe lo que sepas, por ejemplo `{ "platform": "web", "appVersion": "2.4.0" }`. `platform` es el nombre que envía el SDK, como `ios`, `android` o `web`.

### Actualizaciones de Expo

Una actualización tiene un ID distinto en cada plataforma. Después de `ota publish`, pídeselos a Pulso. Este ejemplo usa un token con los alcances `ota` y `releases`, y una actualización publicada con `--message "$GITHUB_SHA"`, como en [Publica desde CI](ota.es.md#publica-desde-ci). [`pulso ota promote`](ota-promote.es.md) puede registrar su propio despliegue:

```sh
TARGETS=$(curl -fsS "$API/ota/updates?channel=production&limit=20" -H "$AUTH" | jq -c --arg commit "$GITHUB_SHA" '
  [.updates[] | select(.message == $commit) | { platform, runtimeVersion, channel, updateId: .id }] | unique_by(.platform)')

curl -fsS "$API/deployments" -H "$AUTH" -d @- <<JSON
{
  "deploymentId": "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT",
  "releaseId": "checkout-2.4.0",
  "environment": "production",
  "targets": $TARGETS
}
JSON
```

Pulso comprueba la plataforma, el canal y la versión de runtime de las actualizaciones que publicó él mismo. Si publicas con otro servicio, envía su ID de actualización y Pulso guarda lo que declares.

## Reintentos y conflictos

Repetir la misma petición no tiene riesgo: Pulso responde 200 y no cambia nada. Lo nuevo recibe un 201.

Lo registrado es definitivo. Si una petición dice otra cosa sobre el mismo ID, como otro commit para `checkout-2.4.0`, Pulso no guarda nada de ella y responde 409 con los campos que difieren:

```json
{
  "error": "Release checkout-2.4.0 is already registered with different values: commitSha",
  "conflicts": ["commitSha"]
}
```

Con `curl -f`, el trabajo falla. Usa un ID nuevo en lugar de repetir la petición. Para previews de cada commit, incluye el commit en el `releaseId`. Un campo que omitiste la primera vez también cuenta como distinto después.

Si registraste algo mal, un administrador o un token con el alcance `manage` puede borrarlo y registrarlo de nuevo, primero los despliegues y luego su versión:

```sh
curl -fsS -X DELETE "$API/deployments/9382716450-1" -H "$AUTH"
curl -fsS -X DELETE "$API/releases/checkout-2.4.0" -H "$AUTH"
```

## Consúltalo

Para leer hace falta el alcance `read` o `releases`.

```sh
# El commit que hay detrás del deploymentId de un error
curl -fsS "$API/deployments/9382716450-1" -H "$AUTH" | jq -r .commitSha

# Qué era una actualización de Expo
curl -fsS "$API/deployments?updateId=6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10" -H "$AUTH"

# Dónde acabó un build de tienda
curl -fsS "$API/deployments?platform=ios&appVersion=2.4.0&buildNumber=241" -H "$AUTH"

# El último despliegue en producción
curl -fsS "$API/deployments?environment=production&limit=1" -H "$AUTH"

# Las versiones de un commit
curl -fsS "$API/releases?commitSha=8f464ccac3c332167104310e84ac399df933edea" -H "$AUTH"
```

Un despliegue tiene esta forma:

```json
{
  "deploymentId": "9382716450-1",
  "releaseId": "checkout-2.4.0",
  "environment": "production",
  "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
  "repository": "https://example.invalid/shop/checkout",
  "createdAt": 1798488000000,
  "targets": [
    {
      "platform": "ios",
      "artifactId": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
      "appVersion": "2.4.0",
      "buildNumber": "241",
      "runtimeVersion": null,
      "channel": null,
      "updateId": null,
      "createdAt": 1798488000000
    }
  ]
}
```

`null` significa desconocido o que no aplica. Las listas van de lo más nuevo a lo más antiguo, hasta `limit` (50 por defecto, 200 como máximo), y `next` es el `before` de la página siguiente. Codifica los ID con barras o espacios. El [protocolo](../protocol/release-registry.md) detalla cada campo, filtro y estado.

## Límites

- El registro solo sabe lo que CI le cuenta. Pulso no comprueba que el commit exista, que un archivo tenga ese hash ni que el despliegue funcionara.
- Los ID que aparecen en los eventos no se registran solos, y no se rellena nada de versiones anteriores. También puedes registrarlas.
- Un build de tienda puede estar en varios entornos. Si el evento no lleva `deploymentId`, la lista los devuelve todos y no elige.
- «El último despliegue» es el último registrado, no una prueba de que todo el mundo lo use.
- Por ahora es una API: el panel solo muestra sus entradas en el [registro de actividad](audit-log.es.md).
