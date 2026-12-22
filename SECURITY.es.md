# Política de seguridad

[English](SECURITY.md) · Español

## Reportar una vulnerabilidad

Reporta las vulnerabilidades en privado mediante el [reporte privado de vulnerabilidades de GitHub](https://github.com/Vdymir/pulso/security/advisories/new). No abras un issue, un pull request ni una discusión pública sobre una vulnerabilidad.

Incluye:

- El componente afectado: servidor, panel, un SDK, el servidor MCP o la CLI.
- La versión o el commit que probaste.
- Los pasos para reproducir el problema, o una prueba de concepto.
- El impacto: qué puede leer, cambiar o ejecutar un atacante.

El mantenedor responde en el aviso privado, comparte allí el avance y publica el aviso cuando hay una corrección. Quien reporta aparece en los créditos del aviso, salvo que pida lo contrario.

## Versiones con soporte

Pulso está en una fase temprana de desarrollo. Las correcciones de seguridad van al último commit de `main`. Los commits anteriores y los forks no reciben correcciones.

## Alcance

Ejemplos de problemas que conviene reportar:

- Acceso a `/api` o al panel sin una credencial válida: el token de administración, una sesión de miembro o un token de API (`pat_...`).
- Un miembro o token de API que llega a una app fuera de su lista, o que puede hacer más de lo que permiten su rol o sus alcances, como un miembro `viewer` o un token `read` que modifica datos, o cualquier token de API que gestiona miembros o tokens.
- Una forma de saltarse el límite de intentos de inicio de sesión, la caducidad de las sesiones o la de las invitaciones.
- Una clave pública (`pk_...`) que permite algo más que enviar datos y leer flags, o que llega a los datos de otra app.
- Un webhook de RevenueCat aceptado sin una cabecera de autorización o una firma válidas.
- Una contraseña, un token, una cookie de sesión, un enlace de invitación o un secreto de webhook escritos en el registro de actividad, o un cambio hecho mediante `/api` que el registro no guarda.
- Inyección a través de los datos de eventos, el feedback o los source maps, como inyección SQL o de scripts en el panel.
- Un SDK que envía datos después de que el usuario retire su consentimiento, o que envía el token de administración o un token de API.

Fuera de alcance:

- Claves públicas que aparecen dentro de las apps. Están pensadas para ser públicas.
- Problemas de configuración de una instalación concreta, como un `ADMIN_TOKEN` débil, un token de API con más alcances de los necesarios o un servidor expuesto sin TLS.
- Reportes de escáneres automáticos sin un impacto demostrado.

## Instalación segura

- Genera un `ADMIN_TOKEN` largo y aleatorio, por ejemplo con `openssl rand -hex 32`, y nunca lo incluyas en una app. Úsalo solo para configurar Pulso y como acceso de emergencia. Rótalo si se filtra: se cierran todas las sesiones del panel abiertas con él.
- Invita a tu equipo como miembros en **Acceso** con el rol más limitado y las menos apps que necesiten, en lugar de compartir `ADMIN_TOKEN`.
- Da al servidor MCP, a la CLI y a CI sus propios tokens de API solo con los alcances que necesitan, como `read` para el servidor MCP y `sourcemaps` para subir source maps, limitados a las apps que usan. Revoca los tokens que ya no uses. Nunca pongas un token de API en una app.
- Sirve Pulso por HTTPS y define `PUBLIC_URL=https://…`, o reenvía `X-Forwarded-Proto: https` desde tu proxy, para que las cookies de sesión se marquen como `Secure`.
- Activa la firma de los webhooks de RevenueCat y guarda el signing secret en Pulso.
- Rota la clave pública de una app en **Ajustes** si se usa de forma indebida.
- Mantén activada la limpieza en el servidor y elige plazos de conservación en la sección **Privacidad** de cada app. Define también un plazo para tus copias de seguridad: conservan los datos borrados después de hacerlas. Consulta [Privacidad y protección de datos](docs/privacy.es.md).
- Abre **Seguridad** en el panel con regularidad. Corrige las recomendaciones que muestra y revisa en el registro de actividad los inicios de sesión fallidos y los accesos denegados. Consulta [Registro de actividad y Centro de seguridad](#registro-de-actividad-y-centro-de-seguridad).
- Instala Pulso a partir de una versión que hayas verificado. Consulta [Verifica las versiones de Pulso](#verifica-las-versiones-de-pulso).

## Claves en las apps

Una app solo necesita su clave pública (`pk_...`) de **Ajustes**. Los usuarios pueden extraer todo lo que va dentro de una app, así que nunca pongas `ADMIN_TOKEN`, un token de API (`pat_...`), la autorización del webhook de RevenueCat (`rcw_...`) ni una clave `sk_...` en el código del cliente ni en la configuración que se distribuye con la app. Los clientes comprueban la clave antes de enviar nada:

| Cliente                     | Si la clave no es una clave pública                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SDK de JavaScript           | `createPulso` rechaza las claves que empiezan por `sk_`, `pat_`, `rcw_` o `Bearer `. Devuelve un cliente desactivado que no hace peticiones y registra `[pulso] disabled:` solo con el prefijo de la clave |
| SDK de Swift                | `Pulso(publicKey:endpoint:)` lanza un error con cualquier clave sin el prefijo `pk_`                                                                                                                       |
| SDK de Kotlin               | El constructor de `Pulso` lanza `IllegalArgumentException` con cualquier clave sin el prefijo `pk_`                                                                                                        |
| SDK de Flutter              | `Pulso.create` lanza `ArgumentError` con cualquier clave sin el prefijo `pk_`                                                                                                                              |
| SDK de Kotlin Multiplatform | El constructor de `Pulso` lanza `IllegalArgumentException` con cualquier clave sin el prefijo `pk_`                                                                                                        |
| CLI (`pulso init`)          | Rechaza cualquier clave sin el prefijo `pk_`                                                                                                                                                               |

Los SDK de Swift, Kotlin, Flutter y Kotlin Multiplatform también rechazan los endpoints que no usan HTTPS, salvo `http://localhost` y `http://127.0.0.1`. Kotlin, Flutter y Kotlin Multiplatform aceptan además `http://10.0.2.2`, la dirección de tu ordenador desde el emulador de Android. La CLI y el servidor MCP rechazan las URL del servidor que no usan HTTPS, salvo en `localhost`.

## Verifica las versiones de Pulso

Cada versión se publica en la [página de versiones de GitHub](https://github.com/Vdymir/pulso/releases) con estos archivos:

| Archivo                                     | Contenido                                                                                          |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `vdymirlabs-pulso*.tgz`                     | Los diez paquetes de npm, como `vdymirlabs-pulso-1.2.3.tgz`                                        |
| `platform-sources.zip`                      | El código de los SDK de Swift, Kotlin, Flutter y Kotlin Multiplatform, el protocolo y los ejemplos |
| `docker-compose.yml`, `compose.secrets.yml` | Los archivos para [instalar con Docker](apps/website/src/content/docs/es/docs/deploy.md)           |
| `source.spdx.json`                          | La lista de materiales de software (SBOM)                                                          |
| `SHA256SUMS`                                | La suma SHA-256 de cada uno de los demás archivos                                                  |

GitHub firma una atestación de procedencia de compilación para cada archivo, incluido `SHA256SUMS`. La atestación demuestra que el archivo lo compiló el workflow de publicación de Pulso en `Vdymir/pulso`, a partir del commit etiquetado.

1. Descarga todos los archivos de la versión en una carpeta, cambiando `v1.2.3` por la versión que quieras:

   ```sh
   gh release download v1.2.3 --repo Vdymir/pulso --dir pulso-v1.2.3
   cd pulso-v1.2.3
   ```

2. Comprueba que los archivos no cambiaron después de compilarse. En macOS usa `shasum -a 256 --check SHA256SUMS`:

   ```sh
   sha256sum --check SHA256SUMS
   ```

3. Comprueba de dónde viene cada archivo con la [CLI de GitHub](https://cli.github.com). El comando falla salvo que GitHub tenga una atestación de ese archivo exacto creada por un workflow de `Vdymir/pulso`:

   ```sh
   gh attestation verify SHA256SUMS --repo Vdymir/pulso
   gh attestation verify vdymirlabs-pulso-1.2.3.tgz --repo Vdymir/pulso
   ```

Una vez verificado `SHA256SUMS`, la comprobación de las sumas cubre también los demás archivos, aunque puedes verificar cada uno de la misma forma.

La SBOM enumera, en formato SPDX, las dependencias que hay en el código de Pulso, con sus versiones y licencias. Cárgala en un analizador como Grype o Dependency-Track para comprobar si la versión tiene vulnerabilidades conocidas.

Las imágenes de contenedor de `ghcr.io/vdymir/pulso` llevan el mismo tipo de atestación. Cubre el índice de la imagen y, a través de él, las dos arquitecturas:

```sh
gh attestation verify oci://ghcr.io/vdymir/pulso:1.2.3 --repo Vdymir/pulso
```

Una etiqueta puede cambiar, así que despliega el digest que muestra este comando, `ghcr.io/vdymir/pulso@sha256:…`, si necesitas ejecutar exactamente lo que verificaste.

Los paquetes `@vdymirlabs/pulso*` están publicados en npm. Desde la 0.1.1, GitHub Actions los publica desde el workflow de versiones mediante la publicación de confianza de npm, con procedencia:

- Ejecuta `npm audit signatures` en tu proyecto después de instalar. Comprueba las firmas del registro y las atestaciones de procedencia de los paquetes instalados.
- Abre el paquete en npmjs.com. La sección **Provenance** enlaza con el commit del código y con la ejecución del workflow que lo publicó.

La versión 0.1.0 se publicó a mano con los archivos de la versión verificada de GitHub, así que tiene firmas del registro pero no procedencia de npm. Para comprobarla, descarga los paquetes de npm y compáralos con el `SHA256SUMS` de la versión, verificado como se indica arriba:

```sh
npm pack @vdymirlabs/pulso@0.1.0 @vdymirlabs/pulso-react@0.1.0
shasum -a 256 --check --ignore-missing SHA256SUMS
```

## Cadena de suministro

Estas protecciones vinculan lo que distribuye Pulso con el código de `main`:

- **Las versiones salen de `main`.** Todo cambio llega a `main` mediante un pull request con la CI en verde. El workflow de publicación solo se ejecuta con etiquetas `v*`, rechaza las etiquetas cuyo commit no está en `main` y espera a que pasen todas las comprobaciones de las plataformas.
- **Las versiones coinciden.** La CI comprueba en cada ejecución que todos los paquetes y SDK declaran la misma versión. Al publicar, comprueba también que esa versión coincide con la etiqueta.
- **Cada paquete se audita antes de publicarse.** El workflow de publicación empaqueta los diez paquetes de npm y falla si un paquete contiene archivos fuera de su lista `files`, tests, configuración local, credenciales o claves privadas, scripts de instalación, dependencias de ejecución sin revisar o rangos `workspace:` sin resolver, o si ocupa más de 2 MB. Cada paquete debe declarar la licencia MIT, incluir un archivo `LICENSE`, apuntar a este repositorio y publicarse con procedencia.
- **Mínimo privilegio.** El job que compila la versión puede leer el repositorio y firmar atestaciones, pero no puede escribir nada. Otro job, que no ejecuta código del repositorio, crea un borrador de versión de GitHub en el entorno protegido `release`, y un mantenedor lo revisa antes de publicarlo. La publicación en npm se ejecuta en el entorno protegido `npm` mediante la publicación de confianza de npm, así que no se guarda ningún token de npm.
- **Sin cachés compartidas** donde se compilan los archivos de la versión, para que una versión no reutilice archivos de otra ejecución.
- **Dependencias fijadas y con espera.** Las GitHub Actions están fijadas al SHA completo de un commit. La CI instala con `bun install --frozen-lockfile`. Dependabot vigila las dependencias de Bun, Gradle, Swift, pub, GitHub Actions y Docker, y espera 7 días antes de proponer una versión nueva. `bun add` y `bun update` solo eligen versiones publicadas hace al menos 3 días. Estas esperas dan tiempo a que una versión secuestrada se denuncie y se retire antes de llegar a Pulso.

## Registro de actividad y Centro de seguridad

Los administradores abren **Seguridad** en el panel, junto a **Acceso**. Tiene dos partes: **Recomendaciones**, con las comprobaciones del Centro de seguridad, y **Registro de actividad**, con el registro de auditoría. Ambas están también disponibles en la API.

### Quién puede consultarlos

Solo el propietario y los miembros con el rol `admin`. Los tokens de API nunca pueden tener el permiso `admin`, así que ningún token `pat_...` puede leer el registro ni las comprobaciones, tenga los alcances que tenga. Un script debe usar `ADMIN_TOKEN` como token Bearer. Ese uso cuenta como uso del token del propietario como Bearer, así que la comprobación `owner_bearer` muestra un aviso durante los 30 días siguientes. Los miembros `admin` los consultan en el panel. Los demás roles y tokens reciben HTTP 403, y el intento queda registrado como `access.denied`.

### Qué guarda el registro de actividad

Pulso registra cada acción del panel o de la API que cambia algo y termina bien, además de los eventos de inicio de sesión y los accesos denegados de la tabla. Las lecturas no se registran, salvo las exportaciones de datos de usuarios. Cada entrada tiene:

| Campo     | Contenido                                                                                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`      | Hora, en milisegundos desde la época Unix                                                                                                                                         |
| `actor`   | `kind` (`owner`, `member` o `token`), `id`, `name` (el email del miembro, el nombre del token u `Owner`) y `via` (`session` o `bearer`). `null` en los inicios de sesión fallidos |
| `appId`   | La app afectada, si la hay                                                                                                                                                        |
| `action`  | Una de las acciones de la tabla siguiente                                                                                                                                         |
| `target`  | Lo afectado: un miembro, un token, la clave de un flag, una incidencia, el seudónimo de un usuario final o el email probado en un inicio de sesión fallido                        |
| `details` | Datos adicionales, como el nuevo rol de un miembro, los alcances y la caducidad de un token o el estado de un flag                                                                |
| `client`  | La dirección del cliente que vio el servidor. Consulta [Direcciones de los clientes](#direcciones-de-los-clientes)                                                                |

| Acción                                                            | Se registra cuando                                                                                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.login`                                                      | Alguien entra al panel. `details.method` es `password` o `token` (`ADMIN_TOKEN`)                                                                                 |
| `auth.login_failed`                                               | Falla un inicio de sesión. Con contraseña, el destino es el email que se probó                                                                                   |
| `auth.logout`                                                     | Alguien cierra sesión                                                                                                                                            |
| `auth.invite_accepted`                                            | Una persona acepta una invitación y elige su contraseña                                                                                                          |
| `access.denied`                                                   | Un miembro con sesión o un token válido llama a una ruta sin el permiso necesario (`reason: "permission"`) o a una app que no está en su lista (`reason: "app"`) |
| `member.invite`, `member.update`, `member.reset`, `member.remove` | Un administrador invita, edita, envía una nueva invitación o elimina a un miembro                                                                                |
| `token.create`, `token.revoke`                                    | Un administrador crea o revoca un token de API                                                                                                                   |
| `app.create`, `app.update`, `app.rotate_key`, `app.delete`        | Se crea una app, cambia su nombre o su signing secret de RevenueCat, recibe una nueva clave pública o se elimina                                                 |
| `privacy.update`                                                  | Cambian los ajustes de limpieza o de conservación de una app. `details.deleted` cuenta las filas borradas en ese momento                                         |
| `app.limits`                                                      | Cambia el límite de ingesta de una app. `details.eventsPerMinute` es el límite nuevo, `0` si no tiene o `null` si usa el del servidor                            |
| `user.export`, `user.erase`                                       | Se exportan o se borran los datos de un usuario final                                                                                                            |
| `flag.update`, `flag.delete`                                      | Se crea, cambia o elimina un feature flag                                                                                                                        |
| `issue.update`, `feedback.update`                                 | Cambia el estado de una incidencia o de un reporte de feedback                                                                                                   |
| `report.create`, `report.update`, `report.delete`                 | Se crea, cambia o borra un informe guardado                                                                                                                      |
| `cohort.create`, `cohort.update`, `cohort.delete`                 | Se crea, cambia o borra una cohorte. Los detalles guardan los tipos de sus condiciones, nunca sus valores                                                        |
| `experiment.create`, `experiment.update`, `experiment.delete`     | Se crea, cambia (también al empezar o detenerse) o borra un experimento                                                                                          |
| `survey.create`, `survey.update`, `survey.delete`                 | Se crea, cambia o borra una encuesta. Los detalles guardan su nombre, estado y número de preguntas, nunca preguntas ni respuestas                                |
| `survey.start`, `survey.stop`                                     | Una encuesta empieza o deja de enviarse a las apps                                                                                                               |
| `alert.create`, `alert.update`, `alert.delete`, `alert.test`      | Se crea, cambia o borra una regla de alerta, o alguien envía una notificación de prueba a un destino                                                             |
| `alert.failed`                                                    | Pulso da por perdida una notificación. El destino afectado va en `target`, y los detalles guardan el número de intentos y el último error                        |
| `digest.create`, `digest.update`, `digest.delete`, `digest.test`  | Se crea, cambia o borra un resumen programado, o se envía con «Enviar ahora». Los detalles guardan su nombre, frecuencia e IDs de destino, nunca sus cifras      |
| `sourcemap.upload`                                                | Se sube un source map                                                                                                                                            |
| `debugfile.upload`, `debugfile.delete`                            | Se sube o se borra un archivo de depuración (mapping de R8, dSYM o símbolos ELF)                                                                                 |

Pulso nunca registra:

- Contraseñas, ni siquiera las escritas en inicios de sesión fallidos, `ADMIN_TOKEN`, los secretos de los tokens de API, las cookies de sesión ni los enlaces de invitación.
- Los signing secrets de RevenueCat. Un cambio se registra como `"signingSecret": "set"` o `"removed"`.
- Los IDs de los usuarios finales. Las exportaciones y los borrados guardan un seudónimo: `sha256:` seguido de los primeros 16 caracteres hexadecimales del hash SHA-256 del ID. No lleva sal, así que quien conozca un ID puede calcular su seudónimo y compararlo: la entrada demuestra que se atendió la solicitud sin guardar el ID.
- Las peticiones sin credenciales válidas (HTTP 401), las que fallan por otros motivos, el tráfico de los SDK a `/v1` y los webhooks de RevenueCat.

Pulso conserva las entradas 365 días y borra las más antiguas al arrancar y después cada hora. Este plazo no se puede configurar y no sigue los ajustes de conservación de las apps. Las entradas se mantienen aunque se elimine su app o su miembro, y ninguna API permite editarlas ni borrarlas. Las copias de seguridad de la base de datos también contienen el registro.

### Direcciones de los clientes

El campo `client` es la dirección de la conexión TCP que llegó a Pulso. Por defecto Pulso no lee `X-Forwarded-For`, porque cualquier cliente puede falsificarla. Detrás de un proxy inverso, como espera el despliegue con Docker, todas las entradas mostrarían entonces la dirección del proxy o la puerta de enlace de Docker, y todos los clientes compartirían el límite de intentos de inicio de sesión. Pon `TRUST_PROXY=1` cuando haya exactamente un proxy inverso delante de Pulso que añada la dirección del cliente a `X-Forwarded-For`: Pulso usará la última dirección de esa cabecera. Actívalo solo si los clientes no pueden llegar a Pulso sin pasar por ese proxy, como ocurre con la publicación del puerto en `127.0.0.1` por defecto.

### Consultar el registro con la API

`GET /api/audit` devuelve primero las entradas más recientes. Parámetros de consulta:

| Parámetro | Significado                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| `limit`   | Entradas por página, de 1 a 200. Por defecto 50                                                              |
| `before`  | El valor `next` de la página anterior. `next` es `null` en la última página                                  |
| `action`  | Una acción exacta, como `auth.login_failed`, o una categoría, como `flag` para `flag.update` y `flag.delete` |
| `appId`   | Solo las entradas de una app                                                                                 |
| `actorId` | Solo las entradas de un miembro o un token, por su ID                                                        |

```sh
export PULSO_URL="https://example.invalid"
export PULSO_ADMIN_TOKEN="$(cat secrets/admin_token)" # ADMIN_TOKEN. Los tokens de API reciben HTTP 403

# Las 50 entradas más recientes
curl -fsS "$PULSO_URL/api/audit" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"

# Inicios de sesión fallidos, 100 por página. Para la siguiente, añade &before= con el valor "next" de la respuesta
curl -fsS "$PULSO_URL/api/audit?action=auth.login_failed&limit=100" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"

# Comprobaciones del Centro de seguridad
curl -fsS "$PULSO_URL/api/security" -H "Authorization: Bearer $PULSO_ADMIN_TOKEN"
```

Una página tiene este aspecto:

```json
{
  "entries": [
    {
      "id": "Xq3v9TmL2kPa",
      "at": 1766140800000,
      "appId": "APP_ID",
      "actor": { "kind": "member", "id": "MEMBER_ID", "name": "ana@example.com", "via": "session" },
      "action": "flag.update",
      "target": "new_checkout",
      "details": { "type": "boolean", "enabled": true, "rules": 0, "rollout": null },
      "client": "203.0.113.7"
    }
  ],
  "next": 812
}
```

### Comprobaciones del Centro de seguridad

`GET /api/security` devuelve `checkedAt` y una lista de comprobaciones, de la más grave a la menos grave. Cada una tiene un `id`, un `level` y, cuando cuenta algo, un `count`, las `apps` afectadas y datos adicionales en `data`. Los niveles son `risk` (corrígelo ya), `warn` (corrígelo pronto), `info` (merece un vistazo) y `ok`.

| Comprobación           | Busca                                                                                                 | Niveles                                                                                                            | Cómo corregirlo                                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https`                | Si `PUBLIC_URL` empieza por `https:`                                                                  | `risk`, o `info` en `localhost`                                                                                    | Sirve Pulso por HTTPS y define `PUBLIC_URL=https://…`. La comprobación solo lee `PUBLIC_URL`, no `X-Forwarded-Proto`                                                                                    |
| `admin_token`          | Un `ADMIN_TOKEN` temporal o de menos de 32 caracteres                                                 | `risk` si es temporal, `warn` si es corto                                                                          | Define `ADMIN_TOKEN` o `ADMIN_TOKEN_FILE` con un valor largo y aleatorio, como la salida de `openssl rand -hex 32`                                                                                      |
| `owner_bearer`         | `ADMIN_TOKEN` usado como token Bearer en los últimos 30 días. Entrar al panel con él no cuenta        | `warn`                                                                                                             | Da a cada herramienta su propio token de API con los alcances que necesita. El aviso desaparece 30 días después del último uso como Bearer                                                              |
| `team_accounts`        | Ningún miembro ha aceptado una invitación, así que todos comparten `ADMIN_TOKEN`                      | `warn`                                                                                                             | Invita a tu equipo en **Acceso**                                                                                                                                                                        |
| `inactive_members`     | Miembros que no han iniciado sesión en 90 días                                                        | `warn`                                                                                                             | Elimina a los miembros que ya no necesitan acceso                                                                                                                                                       |
| `expired_invites`      | Invitaciones que caducaron sin que nadie las aceptara                                                 | `info`                                                                                                             | Envía una nueva invitación o elimina al miembro pendiente                                                                                                                                               |
| `admins`               | Más de 3 miembros con el rol `admin`                                                                  | `info`                                                                                                             | Da `editor` o `viewer` a quien no gestiona miembros, tokens ni apps                                                                                                                                     |
| `tokens_no_expiry`     | Tokens de API activos sin fecha de caducidad                                                          | `warn`                                                                                                             | Crea un sustituto con caducidad y revoca el token anterior                                                                                                                                              |
| `tokens_unused`        | Tokens de API activos con más de 30 días que no se han usado en 90 días                               | `warn`                                                                                                             | Revócalos                                                                                                                                                                                               |
| `tokens_broad`         | Tokens de API activos con el alcance `write` o `manage` que llegan a todas las apps                   | `info`                                                                                                             | Sustitúyelos por tokens limitados a las apps y los alcances que necesitan                                                                                                                               |
| `revenuecat_signature` | Apps que reciben webhooks de RevenueCat sin signing secret                                            | `warn`                                                                                                             | Activa la firma de los webhooks en RevenueCat y guarda el secreto en **Ajustes** de la app                                                                                                              |
| `scrubbing_off`        | Apps con la limpieza en el servidor desactivada                                                       | `warn`                                                                                                             | Vuelve a activar la limpieza en la sección **Privacidad** de la app, salvo que necesites los valores sin limpiar y tengas una base legal para guardarlos                                                |
| `retention_unset`      | Apps que conservan todos los tipos de datos para siempre                                              | `info`                                                                                                             | Elige plazos de conservación en la sección **Privacidad** de la app. Consulta [Conservación](docs/privacy.es.md#conservación)                                                                           |
| `backups`              | Si las copias programadas están activas y al día. Pulso no ve las copias que hacen otras herramientas | `info` si están desactivadas o la primera no ha terminado, `warn` si la última falló o tiene más de dos intervalos | Define `PULSO_BACKUP_DIR` o corrige el error que muestra la comprobación. Consulta [Copias de seguridad](apps/website/src/content/docs/es/docs/deploy.md#copias-de-seguridad)                           |
| `ingest_unlimited`     | Apps sin límite de ingesta, que cualquiera que copie la clave pública puede inundar                   | `info`                                                                                                             | Define un límite en **Ajustes** de la app, o `PULSO_INGEST_LIMIT` para todas. Consulta [Límites de ingesta](apps/website/src/content/docs/es/docs/deploy.md#límites-de-ingesta)                         |
| `ingest_throttled`     | Apps que superaron su límite de ingesta en las últimas 24 horas                                       | `warn`                                                                                                             | Busca un evento que se repita demasiado. Sube el límite si el tráfico es real, o rota la clave pública si alguien abusa de ella                                                                         |
| `failed_logins`        | Inicios de sesión fallidos en las últimas 24 horas                                                    | `warn` desde 5, `risk` desde 20                                                                                    | Filtra el registro de actividad por `auth.login_failed` para ver los emails probados y las direcciones. Rota `ADMIN_TOKEN` si alguien intenta adivinarlo y bloquea las direcciones abusivas en tu proxy |
| `access_denied`        | Accesos denegados en los últimos 7 días                                                               | `info`                                                                                                             | Filtra el registro de actividad por `access.denied`. Ajusta el rol o las apps del miembro si necesita ese acceso, o revoca un token que se esté usando de forma indebida                                |
