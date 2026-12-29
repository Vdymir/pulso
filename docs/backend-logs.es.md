# Registros de tus backends

[English](backend-logs.md) · Español · [Trazas de tus backends](backend-traces.es.md) · [De la app al backend](distributed-traces.es.md) · [Protocolo](../protocol/backend-logs.md)

Busca lo que escribió tu backend cuando algo falló, junto a sus trazas, sus incidentes y las apps que lo usan. Tu backend envía sus registros (_logs_) con [OpenTelemetry](https://opentelemetry.io/), así que no hay que instalar en él ningún SDK de Pulso.

Sirve para averiguar qué pasó en los últimos días. No es un archivo de todo lo que escriben tus servidores.

Está desactivado hasta que permites que una credencial escriba registros. **Los registros suelen llevar datos personales y secretos**, así que lee [qué se guarda](#qué-se-guarda-y-qué-no) antes de activarlo.

## 1. Permite que una credencial escriba registros

Abre la app y ve a **Configuración › Servicios › Registros de tus backends**. Crea una credencial, o elige **Cambiar** en una que ya tengas. Necesitas permiso para gestionar la app. Las credenciales anteriores a esta función solo escriben trazas hasta que las cambies.

- **Guardar registros desde este nivel**: `Aviso o peor` por defecto. La mayoría de servidores escribe muchas más líneas `info` que todas las demás juntas, y nadie las busca después. Lo que queda fuera se cuenta, para que veas cuánto es.
- **Qué queda del texto**: se explica [más abajo](#qué-queda-del-texto).

## 2. Envía registros

### Desde un backend de Node.js

Si ya [envías trazas](backend-traces.es.md#desde-un-backend-de-nodejs), cambia una variable:

```sh
export OTEL_LOGS_EXPORTER=otlp
```

Si no, instala la instrumentación:

```sh
npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node
```

Después, arranca tu backend con estas variables:

```sh
export OTEL_SERVICE_NAME=checkout
export OTEL_RESOURCE_ATTRIBUTES="deployment.environment.name=production,service.version=1.2.3"
export OTEL_EXPORTER_OTLP_ENDPOINT=https://pulso.example.invalid
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_COMPRESSION=gzip
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20otlp_REPLACE_WITH_YOUR_CREDENTIAL"
export OTEL_LOGS_EXPORTER=otlp
export OTEL_METRICS_EXPORTER=none
node --require @opentelemetry/auto-instrumentations-node/register server.js
```

Si la credencial solo puede escribir registros, añade `OTEL_TRACES_EXPORTER=none`.

Lo que envía depende de cómo escribe los registros tu código:

| Tu código usa                                   | Qué necesitas                                                  |
| ----------------------------------------------- | -------------------------------------------------------------- |
| [Pino](https://getpino.io/) o Bunyan            | Nada más                                                       |
| [Winston](https://github.com/winstonjs/winston) | `npm install @opentelemetry/winston-transport`                 |
| `console.log`                                   | No se envía. Usa uno de esos, o un Collector que lea la salida |

Un registro que se escribe mientras se responde una petición lleva por sí solo la traza de esa petición, y Pulso une los dos.

### Desde un Collector

El [Collector de OpenTelemetry](https://opentelemetry.io/docs/collector/) recibe los registros de todos tus backends y los envía juntos. Con la [configuración de las trazas](backend-traces.es.md#desde-un-collector), añade un segundo pipeline que use el mismo exportador:

```yaml
service:
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [otlp_http/pulso]
```

Deja la `sending_queue` de ese ejemplo, con su `max_size`. Si Pulso no responde, el Collector guarda los registros y los envía después.

Filtra en el Collector lo que nunca debe salir de tus servidores. Lo que no envía, Pulso no lo puede guardar por error:

```yaml
processors:
  filter/warnings-and-worse:
    error_mode: ignore
    logs:
      log_record:
        - severity_number != 0 and severity_number < SEVERITY_NUMBER_WARN
```

Añádelo al pipeline con `processors: [filter/warnings-and-worse]`.

OpenTelemetry tiene [SDK para otros lenguajes](https://opentelemetry.io/docs/languages/). Lo que importa es `http/protobuf`: Pulso no recibe JSON ni gRPC.

## 3. Busca

En **Registros de tus backends** tienes:

- **Mensajes más comunes**: los registros parecidos juntos, con cuántos hubo. Empieza aquí. Elige uno para ver sus registros.
- **Registros**: los más recientes primero, de 50 en 50. Abre uno para ver su logger, su versión, el tipo de error y su traza.
- **Recepción**: cuándo llegaron los últimos, qué quedó fuera por su nivel, qué no se guardó y por qué, y el espacio que queda.

Puedes buscar por texto, nivel, entorno, servicio y momento. **Texto** encuentra los registros que tienen todas las palabras, en cualquier orden, en el mensaje, el logger, el evento o el tipo de error. Las mayúsculas dan igual, salvo en letras como la `Ñ`. No hay patrones: `%`, `*` o unas comillas son solo eso. Busca en lo que se guardó, así que con el texto por defecto no puedes buscar un número de pedido.

Una búsqueda lee hasta 500.000 registros, o durante un segundo y medio más o menos. Cuando hay más, dice desde cuándo ha mirado, y **Seguir buscando más atrás** continúa.

Estos sitios enlazan a los registros que les corresponden:

- Una **traza** tiene un enlace a sus registros, y cada registro, uno a su traza. Puede que la traza no esté, si no entró en la [muestra](backend-traces.es.md#envía-solo-una-parte-el-muestreo).
- Un **servicio** enlaza a sus registros, y un [incidente](service-incidents.es.md), a los de ese momento. Los dos necesitan el mismo nombre y entorno en Pulso y en OpenTelemetry. Ocurrieron a la vez, y eso no demuestra que sean la causa.

Los agentes también pueden buscar, con las [herramientas MCP](mcp-service-tools.es.md).

## Qué se guarda y qué no

| Se guarda                                | Nunca se guarda                                                   |
| ---------------------------------------- | ----------------------------------------------------------------- |
| Un texto limpio, salvo que elijas que no | El texto original                                                 |
| Nivel, hora, servicio, entorno y versión | Las trazas de pila, ni nada después de la primera línea           |
| Nombre del logger y del evento           | El resto de atributos y campos, también los tuyos, como `user_id` |
| Tipo de error, como `TypeError`          | Los cuerpos estructurados. Solo se lee su `message` o `msg`       |
| ID de la traza y del span                | Máquina, proceso, contenedor y otros detalles de dónde se ejecuta |

### Qué queda del texto

Un texto es libre: la gente escribe en él correos, tokens, direcciones y SQL. Pulso toma su primera línea, la limpia y guarda solo el resultado. Tú eliges cuánto queda:

| Opción                        | `Order 4512 of user ana failed: no answer from 10.0.0.7` queda como | Elígela cuando                                                            |
| ----------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **Sin sus partes variables**  | `Order [n] of user [redacted] failed: no answer from [ip]`          | Casi siempre. Es la opción por defecto                                    |
| **El mensaje entero, limpio** | `Order 4512 of user ana failed: no answer from [ip]`                | Necesitas los números y los nombres, y tienes un motivo para conservarlos |
| **Nada**                      |                                                                     | Te basta con el nivel, el logger, el tipo de error y la traza             |

Todas, también el mensaje entero, pierden lo que parece un correo, una tarjeta, un teléfono, una dirección IP, un token, una contraseña, el usuario de una ruta como `/home/ana`, los valores del SQL y los parámetros de una URL. Ocurre aunque la app haya desactivado la [limpieza](privacy.es.md#claves-extra-y-desactivar-la-limpieza). Las claves extra de la app también se aplican.

**No puede reconocerlo todo.** En `Ana Pérez canceló el pedido`, el nombre es una palabra más, y se queda con cualquier opción que no sea **Nada**. Un secreto con una forma desconocida también se queda. La protección de verdad es no escribir datos personales en tus registros: escribe `payment failed` y deja la persona para la traza.

Las palabras que reconoce antes de un nombre, como `user` o `customer`, están en inglés.

Un cambio en estos ajustes se aplica a lo que llegue a partir de entonces. Lo guardado sigue igual hasta que caduca.

### De quién son los datos

El consentimiento que dan las personas en tu app no dice nada de lo que tu backend escribe sobre ellas. Tú decides si lo envías y con qué base legal.

**Borrar a una persona.** Pulso encuentra los registros de las peticiones de una persona por su [traza](distributed-traces.es.md), cuando tu app y tu backend están unidos. Al borrar a la persona, esos registros pierden la traza y el mensaje, y queda el texto sin sus partes variables. Los registros de esas trazas que lleguen tarde entran igual. La [exportación](privacy.es.md#solicitudes-de-acceso-portabilidad-y-supresión) de una persona también lleva esos registros, en `backendLogs`.

**Lo que no puede encontrar.** Un registro sin traza, o cuyo texto lleva un nombre, no dice de quién es. Búscalo con la búsqueda. Pulso no puede borrar un registro suelto: caduca en unos días, o borra la app entera. Las copias de seguridad conservan las suyas hasta que rotan.

## Límites

| Qué                               | Límite                                                                                                                |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Tamaño de una petición            | 8 MiB, y 16 MiB una vez descomprimida                                                                                 |
| Registros en una petición         | 20.000. El resto no se guarda                                                                                         |
| Registros por minuto              | 300.000 en el servidor, contando los que quedan fuera. Una app puede usar la mitad, y una credencial, la cuarta parte |
| Peticiones a la vez               | 8, y 4 por credencial. No son las de las trazas                                                                       |
| Servicios de una app, por entorno | 50                                                                                                                    |
| Mensajes distintos de un servicio | 1.000, la mitad para errores. El resto va junto como `(other messages)`                                               |
| Texto de un registro              | 300 caracteres sin sus partes variables, 500 con ellas                                                                |

Quien administra el servidor puede cambiar estos:

| Variable                       | Por defecto | Para qué                                                        |
| ------------------------------ | ----------- | --------------------------------------------------------------- |
| `PULSO_LOGS`                   | `on`        | `off` no recibe registros, sea cual sea la credencial           |
| `PULSO_LOG_RECORDS_PER_MINUTE` | `300000`    | Registros por minuto de todo el servidor, de 1.000 a 10.000.000 |
| `PULSO_LOG_DAYS`               | `3`         | Días que se conservan los registros, de 1 a 90                  |
| `PULSO_LOG_MAX_MB`             | `1024`      | Espacio que pueden ocupar, de 10 a 1.000.000. Es una estimación |

Un registro ocupa unos 130 bytes, y unos 210 con su mensaje entero, así que en 1.024 MB caben unos 8 millones: 30 por segundo durante 3 días. A partir del 90 % del espacio solo se guardan errores, y cuando se llena no se guarda nada más hasta que caduquen los más antiguos. El panel lo dice. Mientras otra app pueda escribir también registros, cada una puede usar la mitad. Las trazas tienen su propio espacio, y ninguna quita el suyo a la otra.

Los registros están en [su propio archivo](storage.es.md), que las copias de seguridad no incluyen salvo que lo pidas. Se borran con la app. Cuando el disco está casi lleno, solo se guardan errores, y después nada, antes de rechazar los datos de las apps.

Si un proxy delante de Pulso limita el tamaño de las peticiones, deja que acepte 8 MiB en `/v1/logs`. Consulta [Trazas y registros de backends](https://pulso.vdymirlabs.com/es/docs/deploy/#trazas-y-registros-de-backends) en la guía de despliegue.

## Cuando un registro llega dos veces

OpenTelemetry envía otra vez un lote cuando no recibe respuesta, y un registro no tiene un ID que diga que es el mismo. Pulso recuerda cada petición durante una hora y no guarda dos veces la misma, ni siquiera cuando solo se guardó una parte. La recepción las cuenta como **Enviados otra vez**.

Aun así puedes ver un registro repetido si un Collector agrupa los registros de otra forma antes de reintentar, si dos Collectors envían los mismos, o pasada una hora. Pulso prefiere un registro repetido a uno perdido. Un registro sin ninguna hora se guarda siempre, porque dos iguales pueden ser dos.

## Si no llega nada

Mira primero **Recepción de registros**. Si no dice nada, las peticiones no llegan a Pulso con una credencial válida. En Node.js, `OTEL_LOG_LEVEL=info` muestra lo que hace el exportador. El Collector escribe la respuesta de Pulso en su propio log.

| Qué ves                                     | Solución                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 401                                         | La credencial es incorrecta, se reemplazó o se revocó. Revisa el `Bearer%20` de `OTEL_EXPORTER_OTLP_HEADERS`                                                                                                                                                             |
| 403                                         | La credencial no puede escribir registros: elige **Cambiar**. O el servidor tiene `PULSO_LOGS=off`                                                                                                                                                                       |
| 404 o una página web                        | `OTEL_EXPORTER_OTLP_ENDPOINT` es la dirección de Pulso, sin `/v1/logs`                                                                                                                                                                                                   |
| 413                                         | Un lote más pequeño, o un proxy con un límite menor que el de Pulso                                                                                                                                                                                                      |
| 415                                         | Pon `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, y gzip o nada de compresión                                                                                                                                                                                             |
| 429                                         | Demasiados registros. Filtra los niveles más bajos en tu logger o en el Collector                                                                                                                                                                                        |
| 503                                         | La recepción dice cuál: demasiadas peticiones a la vez (baja `num_consumers`), un [disco lleno](storage.es.md#cuando-se-llena-el-disco) o un [archivo que no se puede usar](storage.es.md#si-no-se-puede-usar-el-archivo). Quien envía lo intenta otra vez por su cuenta |
| Se cuentan registros por debajo de su nivel | Es lo que elegiste. Guárdalos desde un nivel más bajo si los necesitas                                                                                                                                                                                                   |
| Registros **sin nivel**                     | El logger no lo envía, así que cuentan como `info`. Defínelo en el logger, o guarda desde `info`                                                                                                                                                                         |
| Registros de otro entorno o servicio        | Pon `deployment.environment.name` y `service.name` igual que en la credencial                                                                                                                                                                                            |
| Registros sin `service.name`                | Define `OTEL_SERVICE_NAME`, o elige el servicio en la credencial                                                                                                                                                                                                         |
| Un registro dice que no traía hora válida   | El logger no la envía, o su reloj va más de una hora adelantado. Pulso usa cuándo se recogió, o cuándo llegó                                                                                                                                                             |
| Un registro no tiene traza                  | Se escribió fuera de una petición, o antes de cargar la instrumentación                                                                                                                                                                                                  |
| Un registro no tiene texto                  | Elegiste no guardarlo, o su cuerpo es estructurado y no tiene `message` ni `msg`                                                                                                                                                                                         |

## Lo que aún no hace

- No envía alertas sobre los registros.
- No recibe métricas.
- No añade los registros de un navegador o un teléfono. Para eso está el [SDK](sdk.es.md).
