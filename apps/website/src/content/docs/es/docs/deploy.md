---
title: Despliegue con Docker
description: Despliega la API y el panel de Pulso con Docker Compose, configura la URL pública y respalda SQLite.
head:
  - tag: title
    content: "Aloja tu analítica con Docker | Pulso"
---

La imagen `ghcr.io/vdymir/pulso` contiene la API y el panel, para `amd64` y `arm64`. Necesitas Docker con Compose 2.24.4 o posterior y un proxy HTTPS delante.

## Instalación

Descarga los dos archivos Compose de la última versión en una carpeta propia. El nombre de la carpeta será el del proyecto Compose, que también lleva el volumen de datos.

```sh
mkdir pulso && cd pulso
curl -fsSLO "https://github.com/Vdymir/pulso/releases/latest/download/{docker-compose,compose.secrets}.yml"
```

Crea el token de administración una sola vez. El directorio privado restringe el acceso en el host y el archivo permite la lectura al usuario del contenedor. Guarda una copia en tu gestor de secretos.

```sh
mkdir -m 700 secrets &&
  openssl rand -hex 32 > secrets/admin_token &&
  chmod 444 secrets/admin_token
```

Escribe tu configuración en `.env`, con tu dirección HTTPS en lugar de la del ejemplo, y arranca Pulso. Compose lee ese archivo en cada comando.

```sh
cat > .env <<'EOF'
COMPOSE_FILE=docker-compose.yml:compose.secrets.yml
PUBLIC_URL=https://example.invalid
EOF
docker compose up -d
```

El token se monta en `/run/secrets/admin_token` mediante `ADMIN_TOKEN_FILE`. Recrea el contenedor después de rotarlo. También puedes definir `ADMIN_TOKEN` y prescindir de `compose.secrets.yml`; en producción se requiere exactamente uno de los dos.

Compose publica en `127.0.0.1:4318` y espera que el proxy HTTPS esté en el mismo host. Si el proxy usa la misma red de Docker, conecta a `http://pulso:4318`. Para un proxy remoto, define `PULSO_BIND_ADDRESS` con una IP privada y limita el acceso al proxy mediante el firewall. `PULSO_HOST_PORT` cambia únicamente el puerto del host. `PUBLIC_URL` no configura TLS.

El proceso usa el UID y GID 1000, y debe poder escribir en `/data`, la base y sus archivos WAL y SHM. Si el volumen existente pertenece a root, ajusta los permisos solo en los datos de Pulso antes de reiniciar.

## Actualización

[Haz una copia](#haz-una-copia-antes-de-actualizar), lee las [notas de la versión](https://github.com/Vdymir/pulso/releases) y descarga la imagen nueva:

```sh
docker compose exec pulso bun apps/server/src/backup-cli.ts create --dir /data/backups
docker compose pull
docker compose up -d
```

Pulso actualiza la base de datos al arrancar. Para volver a la versión anterior, restaura también la copia.

### Elige una versión

Define `PULSO_IMAGE` en `.env` para quedarte en una versión hasta que la cambies. Cada versión publica estas etiquetas, aquí con `0.14.1`:

| Etiqueta   | Contenido                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `latest`   | La versión más reciente. Es la que se usa por defecto                                                                                                   |
| `0.13`     | La corrección más reciente de 0.13                                                                                                                      |
| `0.14.1`   | Esa versión                                                                                                                                             |
| `…-native` | Cualquiera de las anteriores con las herramientas para [crashes nativos](https://github.com/Vdymir/pulso/blob/main/docs/symbolication.es.md). Ocupa más |

```sh
echo 'PULSO_IMAGE=ghcr.io/vdymir/pulso:0.14.1' >> .env
```

GitHub firma la procedencia de cada imagen. Compruébala con la [CLI de GitHub](https://cli.github.com):

```sh
gh attestation verify oci://ghcr.io/vdymir/pulso:0.14.1 --repo Vdymir/pulso
```

### Compila desde el código

En una copia del repositorio, `docker compose up -d --build` compila la imagen en vez de descargarla, y `PULSO_IMAGE_TARGET=native` añade las herramientas para crashes nativos. Para pasar una instalación compilada por ti a la imagen publicada, conserva el token y el nombre del proyecto Compose, para que encuentre el mismo volumen, y ejecuta `docker compose pull` antes de `docker compose up -d`.

## Verifica el despliegue

Configura HTTPS delante del puerto 4318. Entra al panel con el token de administración y después invita a tu equipo como se explica más abajo. Crea una app y verifica que la URL del webhook use tu dominio público. El SDK solo necesita la clave pública de la app.

La imagen ya incluye el panel comprimido con Brotli y gzip, y define sus cabeceras de caché. El proxy solo tiene que dejar pasar `Accept-Encoding`, `Cache-Control` y `Vary`.

## Salud y estado del sistema

`GET /health` no necesita credenciales. Lee la base de datos y responde 200 `{"ok":true}`, o 503 `{"ok":false}` si la lectura falla, así que puedes apuntar ahí tu balanceador o monitor de disponibilidad. La imagen incluye un `HEALTHCHECK` que la consulta cada 30 segundos, y `docker compose ps` muestra el resultado. Docker no reinicia por sí solo un contenedor no saludable.

Con `GET /health?background=1`, el 200 dice además si Pulso sigue con sus alertas y monitores: `"background"` es `ok` o `stalled`. Para enterarte de que este servidor se cae, ejecuta una [sonda externa](/es/docs/reference/external-probes/) en otra máquina.

Los administradores abren **Seguridad** y después **Sistema** para ver las versiones de Pulso y Bun, el tamaño de sus archivos, cuánto crecen, el espacio que queda y los eventos que cada app ha recibido en las últimas 24 horas y 7 días. Consulta [Dónde guarda Pulso los datos](/es/docs/reference/storage/), también para saber qué se detiene antes si se llena el disco.

## Apps grandes

Los informes del panel se calculan en hasta dos hilos propios, así que los SDK siguen enviando datos mientras alguien abre un informe sobre millones de eventos. Los hilos arrancan con el primer informe y usan unos 100 MB de memoria en total. Necesitan un segundo núcleo de CPU para trabajar a la vez que el resto del servidor.

Como referencia, con 2 millones de eventos en una app, el **Resumen** de los últimos 30 días tarda menos de un segundo en un portátil reciente.

## Acceso del equipo

`ADMIN_TOKEN` es la credencial del propietario. Úsalo para configurar Pulso y como acceso de emergencia, y da a cada persona su propia cuenta para poder limitar y revocar el acceso de forma individual.

Un administrador invita a otras personas en **Acceso** con un email, un nombre, un rol y, si quiere, las apps que pueden ver. Pulso muestra un enlace de invitación de un solo uso válido durante 7 días. Envíalo por un canal privado. La persona lo abre, elige una contraseña de al menos 12 caracteres y después entra con su email y contraseña. Una nueva invitación también sirve para restablecer la contraseña: la anterior deja de funcionar.

| Rol      | Acceso                                                                                                                              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `viewer` | Consulta métricas, eventos, incidencias, comentarios y flags                                                                        |
| `editor` | Lo mismo que `viewer`, y además edita flags, cambia el estado de incidencias y comentarios, vincula correcciones y sube source maps |
| `admin`  | Todo, incluidas apps, claves, borrado de datos de usuarios, miembros y tokens de API. Los administradores ven todas las apps        |

La sesión del panel es una cookie `HttpOnly` y `SameSite=Strict`. Termina tras 12 horas sin actividad, a los 7 días del inicio de sesión como máximo y en cuanto un administrador cambia el rol o las apps del miembro, restablece su contraseña o lo elimina. Tras 5 intentos fallidos para una cuenta, o 30 desde un mismo cliente, en 15 minutos, Pulso rechaza nuevos intentos durante un tiempo. Al rotar `ADMIN_TOKEN` se cierran todas las sesiones abiertas con él.

Cada miembro cambia su contraseña y cierra sus demás sesiones en **Preferencias**, en el menú de la cuenta. Para cambiar la contraseña hace falta la actual, y al hacerlo terminan las demás sesiones de ese miembro. Quien entró con `ADMIN_TOKEN` puede cerrar las demás sesiones abiertas con él.

Las cookies de sesión solo se marcan como `Secure` cuando Pulso sabe que la conexión usa HTTPS. Define `PUBLIC_URL=https://…` o haz que tu proxy envíe `X-Forwarded-Proto: https`. Si el proxy también añade `X-Forwarded-For`, pon `TRUST_PROXY=1` para que los límites de inicio de sesión y el registro de actividad vean la dirección de cada cliente en lugar de la del proxy.

Para herramientas y CI, crea tokens de API en **Acceso** en lugar de compartir `ADMIN_TOKEN`: el alcance `read` para el [servidor MCP](/es/docs/reference/mcp/), el alcance `sourcemaps` para subir source maps, el alcance `ota` para publicar [actualizaciones OTA de Expo](/es/docs/reference/ota/#publica-desde-ci) y el alcance `releases` para el [registro de versiones](/es/docs/reference/release-registry/), cada uno limitado a las apps que necesita. El secreto se muestra una sola vez y los tokens caducan a los 90 días por defecto. Nunca pongas un token en una app.

### Revisa la actividad y las recomendaciones

Los administradores abren **Seguridad**, junto a **Acceso**, para ver recomendaciones sobre este servidor y el registro de actividad. El registro guarda quién cambió qué, cuándo y desde qué dirección: inicios de sesión, intentos fallidos, accesos denegados y cada cambio en miembros, tokens, apps, ajustes de privacidad, flags, incidencias y feedback. Nunca guarda contraseñas, tokens, enlaces de invitación ni secretos de webhooks, y conserva las entradas 365 días. Detrás de un proxy inverso, la dirección es la del proxy, porque Pulso no confía en las cabeceras reenviadas. Los tokens de API no pueden leer el registro, así que los scripts llaman a `GET /api/audit` con `ADMIN_TOKEN`. Consulta el [registro de actividad](/es/docs/reference/audit-log/) para ver cada acción y el [Centro de seguridad](/es/docs/reference/security-center/) para ver cada comprobación y cómo corregirla.

## Copias de seguridad

Pulso lo guarda todo en un único archivo SQLite, `/data/pulso.db`, dentro del volumen `pulso-data`, salvo los archivos de las [actualizaciones OTA de Expo](/es/docs/reference/ota/), que están en `/data/ota`, y las trazas y los registros de backends, en `/data/pulso-telemetry.db`. **Las copias no los incluyen** salvo que [lo pidas](/es/docs/reference/storage/#copias-de-seguridad). No copies ese archivo a mano con Pulso en marcha: los datos recientes esperan en `pulso.db-wal`, así que la copia puede quedar incompleta o dañada. Pulso hace sus propias copias, que son coherentes aunque esté recibiendo eventos.

### Programa las copias

Define `PULSO_BACKUP_DIR` para activarlas. La primera copia empieza al arrancar el servidor.

```sh
export PULSO_BACKUP_DIR=/data/backups
docker compose up -d
```

| Variable                      | Por defecto | Para qué sirve                                                            |
| ----------------------------- | ----------- | ------------------------------------------------------------------------- |
| `PULSO_BACKUP_DIR`            | Sin definir | Directorio de las copias. Sin él, Pulso no hace ninguna                   |
| `PULSO_BACKUP_INTERVAL_HOURS` | `24`        | Horas entre copias, de 1 a 720                                            |
| `PULSO_BACKUP_KEEP`           | `7`         | Copias que se conservan. Cada copia nueva correcta borra las más antiguas |

Cada copia es una base de datos completa con su hora UTC en el nombre, como `pulso-20261221T160000Z.db`. Pulso comprueba su integridad antes de darle ese nombre. Tampoco empieza una copia que no quepa en el disco. Si una copia falla, Pulso registra el error, conserva las anteriores y lo reintenta una hora después. **Seguridad** avisa a los administradores de las copias fallidas y atrasadas.

**Lleva las copias a otra máquina.** `/data/backups` está en el mismo volumen que la base, así que sirve tras un error o una mala actualización, pero no si pierdes el disco o el volumen. Monta un directorio de otro disco o sincroniza los archivos con un almacenamiento externo. Si montas uno, el UID 1000 debe poder escribir en él.

Si publicas [actualizaciones OTA de Expo](/es/docs/reference/ota/#en-producción), cada copia guarda también sus archivos en `pulso-ota-files`, dentro del mismo directorio. Esos archivos nunca cambian, así que todas las copias comparten uno solo de cada: una copia nueva solo añade los nuevos, y la rotación borra los que ya no necesita ninguna. **Lleva siempre `pulso-ota-files` junto con los archivos `.db`.** Al sincronizarlos con otro sitio, copia primero la carpeta y después los `.db`, para que cada base encuentre allí sus archivos.

Una copia contiene lo mismo que la base: datos de usuarios, hashes de contraseñas y tokens, y secretos de webhooks. Pulso crea los archivos de forma que solo su usuario pueda leerlos. Mantén las copias externas privadas y cifradas.

### Haz una copia antes de actualizar

Funciona con Pulso en marcha:

```sh
docker compose exec pulso bun apps/server/src/backup-cli.ts create
docker compose exec pulso bun apps/server/src/backup-cli.ts list
```

Añade `--dir /data/backups` si no has definido `PULSO_BACKUP_DIR`. Estas copias cuentan para `PULSO_BACKUP_KEEP`. Si quieres conservar una más tiempo, cópiala a otro sitio, con `pulso-ota-files` al lado.

### Restaura una copia

Detén Pulso antes. El comando comprueba la copia y no continúa si la base sigue en uso.

```sh
docker compose stop pulso
docker compose run --rm pulso bun apps/server/src/backup-cli.ts restore pulso-20261221T160000Z.db
docker compose up -d
```

También recupera los archivos de actualizaciones OTA que le falten al servidor, desde la carpeta `pulso-ota-files` que está junto a la copia. Nunca borra archivos, así que los más nuevos se quedan para la base sustituida. Si alguno no está en ninguno de los dos sitios, la base se restaura igualmente, con un aviso: pon la carpeta junto a la copia y restaura otra vez, o vuelve a publicar esas actualizaciones. Las copias anteriores a que Pulso incluyera estos archivos funcionan igual.

La base sustituida se queda junto a la nueva como `pulso.db.before-restore-…`. Bórrala cuando hayas comprobado el resultado, porque ocupa espacio y contiene datos personales. Si la base actual está dañada y no se puede leer, añade `--force`.

Restaurar es volver atrás en todo: los miembros y tokens de API que quitaste después de la copia vuelven a funcionar, y los datos de usuarios que borraste reaparecen. Revisa **Acceso** y repite los borrados.

Ensaya una restauración en otra máquina de vez en cuando, y usa `verify ARCHIVO` para comprobar una copia, con sus archivos OTA, sin restaurarla. Sin Docker, ejecuta los mismos comandos con `bun run --filter @vdymirlabs/pulso-server backup create`, con los mismos `DATABASE_PATH`, `PULSO_TELEMETRY_PATH` y `PULSO_OTA_DIR` que el servidor.

Conserva el volumen al reemplazar el contenedor.

## Límites de ingesta

La clave pública va dentro de tu app, así que cualquiera puede copiarla y enviar eventos con ella. Un error que envía en bucle tiene el mismo efecto. Sin un límite, ambos pueden llenar el disco.

`PULSO_INGEST_LIMIT` define cuántos eventos por minuto puede enviar cada app. Una app puede tener su propio límite, o ninguno, en **Ajustes → Límite de ingesta**. Por defecto no hay límite.

El límite es una media. Tras un periodo tranquilo, una app puede enviar de golpe lo equivalente a diez minutos, y al menos 1.000 eventos, para que los dispositivos que recuperan la conexión entreguen lo que guardaron. El feedback cuenta como un evento más otro por cada 20 KB de captura, y una respuesta de encuesta cuenta como uno. Los flags y las definiciones de encuestas nunca se limitan. Los webhooks de RevenueCat tampoco.

Por encima del límite, Pulso responde 429 e indica cuándo volver a intentarlo. Los dispositivos guardan sus eventos y los envían después, pero sus colas son pequeñas: si una app sigue por encima del límite, descartan los más antiguos. Elige un límite bastante por encima de tu minuto de más tráfico. **Seguridad** te avisa cuando una app lo ha superado en las últimas 24 horas.

## Alertas

Pulso puede avisar a tu equipo en Slack, Microsoft Teams, Discord, por email o en tu propio webhook cuando falla una app o cambian su uso o sus ingresos. Los destinos se definen en el servidor con `PULSO_ALERT_DESTINATIONS`, porque contienen secretos, y en la sección **Alertas** de cada app eliges de qué avisar. Consulta [Alertas salientes](/es/docs/reference/alerts/).

## Monitores de servicios

Una app puede tener [monitores](/es/docs/reference/service-monitors/) que comprueban las URL de su backend desde este servidor. Sin ellos, Pulso no envía esas peticiones. Solo llegan a direcciones públicas, salvo que añadas otras:

| Variable                     | Por defecto | Para qué                                                                                                                                                                                        |
| ---------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PULSO_MONITORS`             | `on`        | `off` detiene todos los monitores del servidor. Úsalo al restaurar una copia en otra máquina, o la copia también comprobará tus servicios                                                       |
| `PULSO_MONITOR_ALLOW`        | Sin definir | Hosts privados, `host:puerto`, direcciones y redes a los que pueden llegar, separados por comas. Puede usarlos cualquiera que gestione una app                                                  |
| `PULSO_MONITOR_HISTORY_DAYS` | `365`       | Días de [historial](/es/docs/reference/service-history/) e [incidentes](/es/docs/reference/service-incidents/) de los monitores, de 7 a 1.095. Unos 75 MiB al año con 300 monitores cada minuto |

Los monitores corren en esta máquina, así que no pueden saber si se cae. Para eso usa una [sonda externa](/es/docs/reference/external-probes/).

## Trazas y registros de backends

Los backends pueden enviar sus [trazas](/es/docs/reference/backend-traces/) con OpenTelemetry a `/v1/traces`, y sus [registros](/es/docs/reference/backend-logs/) a `/v1/logs`. No se acepta nada hasta que alguien crea una credencial, y los registros también hay que permitirlos en ella. `PULSO_TRACES=off` y `PULSO_LOGS=off` los rechazan todos, y [otras variables](/es/docs/reference/configuration/) definen sus límites, días y espacio.

Sus peticiones llegan a 8 MiB. nginx rechaza más de 1 MB por defecto, así que súbelo solo ahí:

```nginx
location ~ ^/v1/(traces|logs)$ {
  client_max_body_size 8m;
  proxy_pass http://127.0.0.1:4318;
}
```

Si tus backends llegan a Pulso por una red privada, tu proxy no tiene que publicar esas rutas.

## Conservación de datos

Pulso lo conserva todo hasta que lo borres. En su sección **Privacidad**, cada app puede hacer caducar la analítica, los errores, el feedback, las capturas y los ingresos tras un número de días, y limpiar los datos personales antes de guardarlos. Las copias de seguridad hechas antes de un borrado siguen conteniendo los datos borrados, así que define también un plazo para ellas. Consulta [Privacidad y protección de datos](/es/docs/reference/privacy/).

[Política de seguridad](/es/docs/reference/security/)
