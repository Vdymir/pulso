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
- Un monitor de servicio que se conecta a una dirección que el operador no permitió, como una privada o de metadatos de la nube, o que revela una respuesta, una cabecera o una dirección resuelta.
- Una credencial de sonda (`prb_...`) que hace algo más que enviar los informes de su propia sonda, o una sonda que muestra sus secretos o los envía a otro sitio.
- Un SDK que envía datos después de que el usuario retire su consentimiento, o que envía el token de administración o un token de API.

Fuera de alcance:

- Claves públicas que aparecen dentro de las apps. Están pensadas para ser públicas.
- Problemas de configuración de una instalación concreta, como un `ADMIN_TOKEN` débil, un token de API con más alcances de los necesarios o un servidor expuesto sin TLS.
- Reportes de escáneres automáticos sin un impacto demostrado.

## Instalación segura

- Genera un `ADMIN_TOKEN` largo y aleatorio, por ejemplo con `openssl rand -hex 32`, y nunca lo incluyas en una app. Úsalo solo para configurar Pulso y como acceso de emergencia. Rótalo si se filtra: se cierran todas las sesiones del panel abiertas con él.
- Invita a tu equipo como miembros en **Acceso** con el rol más limitado y las menos apps que necesiten, en lugar de compartir `ADMIN_TOKEN`.
- Da al servidor MCP, a la CLI y a CI sus propios tokens de API solo con los alcances que necesitan, como `read` para el servidor MCP, `sourcemaps` para subir source maps, `ota` para publicar actualizaciones de Expo y `releases` para registrar versiones, limitados a las apps que usan. Revoca los tokens que ya no uses. Nunca pongas un token de API en una app.
- Sirve Pulso por HTTPS y define `PUBLIC_URL=https://…`, o reenvía `X-Forwarded-Proto: https` desde tu proxy, para que las cookies de sesión se marquen como `Secure`.
- Activa la firma de los webhooks de RevenueCat y guarda el signing secret en Pulso.
- Rota la clave pública de una app en **Ajustes** si se usa de forma indebida.
- Deja `PULSO_MONITOR_ALLOW` vacío salvo que monitorices servicios privados, y entonces escribe hosts exactos: cualquiera que gestione una app puede hacer que el servidor les envíe peticiones. Si puedes, limita también con un cortafuegos adónde se conecta el servidor. Consulta [Monitoriza tus servicios de backend](docs/service-monitors.es.md#seguridad).
- Si usas una [sonda externa](docs/external-probes.es.md), guarda sus destinos y su credencial en archivos que solo pueda leer ella, en otra máquina que la de Pulso.
- Da a cada backend o Collector que envía [trazas](docs/backend-traces.es.md) o [registros](docs/backend-logs.es.md) su propia credencial, limitada a su entorno y, si puedes, a su servicio. Nunca pongas una en una app. Permite los registros solo a las que los necesiten, y no escribas secretos en ellos: Pulso los limpia, y no puede reconocerlos todos.
- Mantén activada la limpieza en el servidor y elige plazos de conservación en la sección **Privacidad** de cada app. Define también un plazo para tus copias de seguridad: conservan los datos borrados después de hacerlas. Protege el [archivo de las trazas y los registros](docs/storage.es.md) de tus backends, y sus copias, igual que la base de datos. Consulta [Privacidad y protección de datos](docs/privacy.es.md).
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
| `vdymirlabs-pulso*.tgz`                     | Los once paquetes de npm, como `vdymirlabs-pulso-1.2.3.tgz`                                        |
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
- **Cada paquete se audita antes de publicarse.** El workflow de publicación empaqueta los once paquetes de npm y falla si un paquete contiene archivos fuera de su lista `files`, tests, configuración local, credenciales o claves privadas, scripts de instalación, dependencias de ejecución sin revisar o rangos `workspace:` sin resolver, o si ocupa más de 2 MB. Cada paquete debe declarar la licencia MIT, incluir un archivo `LICENSE`, apuntar a este repositorio y publicarse con procedencia.
- **Mínimo privilegio.** El job que compila la versión puede leer el repositorio y firmar atestaciones, pero no puede escribir nada. Otro job, que no ejecuta código del repositorio, crea un borrador de versión de GitHub en el entorno protegido `release`, y un mantenedor lo revisa antes de publicarlo. La publicación en npm se ejecuta en el entorno protegido `npm` mediante la publicación de confianza de npm, así que no se guarda ningún token de npm.
- **Sin cachés compartidas** donde se compilan los archivos de la versión, para que una versión no reutilice archivos de otra ejecución.
- **Dependencias fijadas y con espera.** Las GitHub Actions están fijadas al SHA completo de un commit. La CI instala con `bun install --frozen-lockfile`. Dependabot vigila las dependencias de Bun, Gradle, Swift, pub, GitHub Actions y Docker, y espera 7 días antes de proponer una versión nueva. `bun add` y `bun update` solo eligen versiones publicadas hace al menos 3 días. Estas esperas dan tiempo a que una versión secuestrada se denuncie y se retire antes de llegar a Pulso.

## Registro de actividad y Centro de seguridad

El [registro de actividad](docs/audit-log.es.md) guarda quién cambió qué, los inicios de sesión y los accesos denegados, y el [Centro de seguridad](docs/security-center.es.md) comprueba este servidor y sus apps. Los administradores abren ambos en **Seguridad**, junto a **Acceso**, o los leen con la API.
