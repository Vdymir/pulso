# Trazas de tus backends

[English](backend-traces.md) · Español · [Registros de tus backends](backend-logs.es.md) · [Monitores de servicios](service-monitors.es.md) · [Rendimiento de tus apps](performance.es.md) · [Protocolo](../protocol/backend-traces.md)

Mira cuánto tarda cada petición a tu backend, cuáles fallan y en qué se va el tiempo, junto a las apps que lo usan. Tu backend envía sus trazas con [OpenTelemetry](https://opentelemetry.io/), el estándar abierto, así que no hay que instalar en él ningún SDK de Pulso.

Una **traza** es el recorrido de una petición. Se compone de **spans**: la petición que entra, la consulta a la base de datos, la llamada a otro servicio.

Está desactivado hasta que creas una credencial. No cambia nada en tus apps ni en sus cifras.

## 1. Crea una credencial

Abre la app y ve a **Configuración › Servicios › Trazas de tus backends › Nueva credencial**. Necesitas permiso para gestionar la app.

- **Entorno**: no se guardan los spans que digan otro, así que un servidor de pruebas no puede escribir en producción.
- **Servicio**: el `service.name` del backend. Déjalo vacío para un Collector que envía varios.

El secreto empieza por `otlp_` y se muestra una vez. Solo sirve para escribir en esa app: trazas, y [registros](backend-logs.es.md) si lo permites. Nunca lo pongas en una app ni en una página web: la ruta no acepta navegadores.

## 2. Envía trazas

### Desde un backend de Node.js

Instala la instrumentación, que conoce HTTP, Express, PostgreSQL y muchos otros:

```sh
npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node
```

Arranca tu backend con estas variables. No tienes que cambiar su código:

```sh
export OTEL_SERVICE_NAME=checkout
export OTEL_RESOURCE_ATTRIBUTES="deployment.environment.name=production,service.version=1.2.3"
export OTEL_EXPORTER_OTLP_ENDPOINT=https://pulso.example.invalid
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_COMPRESSION=gzip
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20otlp_REPLACE_WITH_YOUR_CREDENTIAL"
export OTEL_METRICS_EXPORTER=none
export OTEL_LOGS_EXPORTER=none
node --require @opentelemetry/auto-instrumentations-node/register server.js
```

Las dos últimas variables desactivan las métricas, que Pulso no recibe, y los registros, que antes necesitan [tu permiso](backend-logs.es.md). El `%20` es un espacio.

OpenTelemetry tiene [SDK para otros lenguajes](https://opentelemetry.io/docs/languages/), y la mayoría lee las mismas variables. Lo que importa es `http/protobuf`: Pulso no recibe JSON ni gRPC.

### Desde un Collector

El [Collector de OpenTelemetry](https://opentelemetry.io/docs/collector/) recibe las trazas de todos tus backends, también con gRPC, y las envía juntas. Las guarda un rato si Pulso no responde, y solo él necesita la credencial.

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:4318
exporters:
  otlp_http/pulso:
    endpoint: https://pulso.example.invalid
    headers:
      Authorization: Bearer ${env:PULSO_BACKEND_CREDENTIAL}
    sending_queue:
      num_consumers: 2
      batch:
        flush_timeout: 5s
        min_size: 2000
        max_size: 5000
service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [otlp_http/pulso]
```

Deja `max_size`: sin él, un lote no tiene límite. Pulso acepta hasta 4 peticiones a la vez de cada credencial, así que bastan 2 consumidores. Las versiones anteriores del Collector llaman `otlphttp` a este exportador.

El puerto 4318 es el habitual de OpenTelemetry y también el de Pulso. En la misma máquina, usa otro para el Collector.

## 3. Míralas

En **Trazas de tus backends** tienes:

- **Operaciones**: cuántas hubo, cuántas fallaron y el tiempo por debajo del cual tardaron el 50, el 95 y el 99 %. Elige una para ver sus trazas.
- **Trazas**: hasta 50, las más recientes o las más lentas, por servicio, entorno, momento, duración y errores. Elige una para ver sus spans.
- **Recepción**: cuándo llegaron los últimos spans, qué no se guardó y por qué, y el espacio que queda.

Cada servicio tiene un enlace a sus trazas, y cada [incidente](service-incidents.es.md), uno a las trazas de ese momento. Funcionan si el servicio tiene en Pulso el mismo nombre y entorno que en OpenTelemetry. Pulso no añade servicios por ti.

Para ver cada petición de tu app junto a lo que hizo tu backend, [une los dos lados](distributed-traces.es.md).

Los agentes pueden leer todo esto con las [herramientas MCP](mcp-service-tools.es.md).

## Envía solo una parte: el muestreo

Con mucho tráfico, una parte de las trazas dice casi lo mismo y cuesta menos. Decídelo en el SDK o en el Collector, donde una traza se conserva o se descarta entera. Pulso conserva todo lo que recibe.

**En el Collector, la misma parte de todo.** Lo mejor si quieres saber cuántas peticiones hubo, porque escribe su proporción en cada span y Pulso puede estimar el total:

```yaml
processors:
  probabilistic_sampler:
    mode: proportional
    sampling_percentage: 10
```

**En el Collector, después de ver la traza.** Lo mejor para investigar, porque conserva todos los errores y las peticiones lentas:

```yaml
processors:
  tail_sampling:
    decision_wait: 10s
    policies:
      - name: errors
        type: status_code
        status_code: { status_codes: [ERROR] }
      - name: slow
        type: latency
        latency: { threshold_ms: 1000 }
      - name: some-of-the-rest
        type: probabilistic
        probabilistic: { sampling_percentage: 10 }
```

Añade el que elijas al pipeline, como `processors: [probabilistic_sampler]` o `processors: [tail_sampling]`. `tail_sampling` viene en la versión `contrib` del Collector. Todos los spans de una traza deben pasar por el mismo Collector.

**En el SDK.** Lo más sencillo, sin Collector:

```sh
export OTEL_TRACES_SAMPLER=traceidratio
export OTEL_TRACES_SAMPLER_ARG=0.1
```

En un servicio al que solo llaman tus propios backends, usa `parentbased_traceidratio`, para que guarde las mismas trazas que ellos. No lo uses donde llaman tus apps u otras personas: guarda todas las peticiones que [lo piden](distributed-traces.es.md#muestreo-revísalo-antes-de-publicar), diga lo que diga el número.

### Qué significan entonces las cifras

| La tabla dice                    | Por qué                                                                                  | De qué te puedes fiar                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `1.234`                          | Todos los spans dicen que no se descartó nada                                            | De la cantidad y los tiempos                                               |
| `unas 11.800, a partir de 1.180` | Todos los spans dicen su proporción                                                      | Es una estimación. En los tiempos, cada span cuenta por los que representa |
| `llegaron 1.234`                 | Algún span no dice su proporción. El SDK de Node.js nunca lo hace, con muestreo o sin él | Solo de que llegaron. Los errores y tiempos son de esos, no de tu tráfico  |

Con `tail_sampling`, los errores y las peticiones lentas son más comunes en Pulso que en tu backend. No saques de ahí un porcentaje de errores.

## Qué se guarda y qué no

OpenTelemetry recoge más de lo que parece: SQL, direcciones, cabeceras y a veces usuarios. Pulso lee una lista corta y descarta lo demás antes de guardarlo.

| Se guarda                                                  | No se guarda nunca                                           |
| ---------------------------------------------------------- | ------------------------------------------------------------ |
| Nombre, tipo, inicio, duración y si falló                  | El mensaje de un error, las excepciones y su traza de pila   |
| Servicio, entorno y versión                                | Máquina, proceso, contenedor y otros detalles de dónde corre |
| Método, ruta y estado HTTP                                 | URL, parámetros, cabeceras, cookies y cuerpos                |
| Tipo del error, como `TypeError`                           | Direcciones y navegadores de los clientes                    |
| Base de datos, operación y tabla                           | SQL y sus valores                                            |
| Host y puerto de lo que llama tu backend                   | ID de usuarios y cualquier otro atributo, también los tuyos  |
| Sistema de colas o RPC, destino, servicio, método y estado | Eventos y enlaces entre trazas                               |

Los nombres también se limpian: `GET /users/42?token=x` queda en `GET /users/:id`, y una sentencia SQL entera, en su verbo y su tabla. Las [claves extra](privacy.es.md#claves-extra-y-desactivar-la-limpieza) de la app descartan los atributos que las contienen. La limpieza no puede reconocerlo todo, así que no pongas datos personales en el nombre de un span o de una ruta.

**Quién es responsable.** El consentimiento que dan las personas en tu app es sobre tu app. No dice nada de lo que tu backend registra de sus peticiones, y Pulso no puede saberlo. Tú decides si lo envías y con qué base.

**Borrar a una persona.** Pulso no guarda ningún usuario en estos spans. Solo conoce los que continuaron una petición de tu app, cuando [unes los dos lados](distributed-traces.es.md#privacidad): esos están en la exportación de la persona, y al borrarla se rompe la relación. El resto no puede encontrarlos. Todos caducan en unos días.

## Límites

| Qué                                             | Límite                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------- |
| Tamaño de una petición                          | 8 MiB, y 16 MiB descomprimida                                                    |
| Spans en una petición                           | 20.000. El resto no se guarda                                                    |
| Spans por minuto                                | 600.000 en el servidor. Una app puede usar la mitad, y una credencial, un cuarto |
| Peticiones a la vez                             | 8, y 4 de cada credencial                                                        |
| Servicios de una app, por entorno               | 50                                                                               |
| Nombres distintos de operaciones en un servicio | 1.000. El resto va junto                                                         |
| Credenciales de una app                         | 20                                                                               |

Quien administra el servidor puede cambiar estos:

| Variable                       | Por defecto | Para qué                                                        |
| ------------------------------ | ----------- | --------------------------------------------------------------- |
| `PULSO_TRACES`                 | `on`        | `off` no recibe trazas, sea cual sea la credencial              |
| `PULSO_TRACE_SPANS_PER_MINUTE` | `600000`    | Spans por minuto de todo el servidor, de 1.000 a 10.000.000     |
| `PULSO_TRACE_DAYS`             | `7`         | Días que se conservan los spans, de 1 a 90                      |
| `PULSO_TRACE_MAX_MB`           | `2048`      | Espacio que pueden ocupar, de 10 a 1.000.000. Es una estimación |

Un span ocupa unos 185 bytes, así que en 2.048 MB caben unos 11 millones: 18 por segundo durante 7 días. Cuando el espacio se llena, no se guarda nada más hasta que caduquen los más antiguos, y el panel lo dice. Mientras otra app tenga también una credencial, cada una puede usar la mitad.

Los spans están en [su propio archivo](storage.es.md), que las copias de seguridad no incluyen salvo que lo pidas. Se borran con la app. Cuando el disco está casi lleno, se rechazan antes que los datos de las apps.

Si un proxy delante de Pulso limita el tamaño de las peticiones, deja que acepte 8 MiB en `/v1/traces`. nginx acepta 1 MB por defecto. Consulta [Trazas y registros de backends](https://pulso.vdymirlabs.com/es/docs/deploy/#trazas-y-registros-de-backends) en la guía de despliegue.

## Reemplaza o revoca una credencial

**Nuevo secreto** te da otro, y el actual funciona 24 horas más. La tabla dice si alguien lo sigue usando. Si el secreto se filtró, elige **Revocar** y crea otra credencial: deja de funcionar al momento y sus spans se quedan.

## Si no llega nada

Mira primero **Recepción de trazas**: dice qué no se guardó en los últimos 7 días. Si no dice nada, las peticiones no llegan a Pulso con una credencial válida. En Node.js, `OTEL_LOG_LEVEL=info` muestra lo que hace el exportador. El Collector escribe la respuesta de Pulso en su propio log.

| Qué ves                                | Solución                                                                                                                                                                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 401                                    | La credencial es incorrecta, se reemplazó o se revocó. Revisa el `Bearer%20` de `OTEL_EXPORTER_OTLP_HEADERS`                                                                                                                                                             |
| 403                                    | El servidor tiene `PULSO_TRACES=off`, o la credencial solo puede escribir registros                                                                                                                                                                                      |
| 404 o una página web                   | `OTEL_EXPORTER_OTLP_ENDPOINT` es la dirección de Pulso, sin `/v1/traces`                                                                                                                                                                                                 |
| 413                                    | Un lote más pequeño, o un proxy con un límite menor que el de Pulso                                                                                                                                                                                                      |
| 415                                    | Pon `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, y gzip o nada de compresión                                                                                                                                                                                             |
| 429                                    | Demasiados spans. Envía una muestra                                                                                                                                                                                                                                      |
| 503                                    | La recepción dice cuál: demasiadas peticiones a la vez (baja `num_consumers`), un [disco lleno](storage.es.md#cuando-se-llena-el-disco) o un [archivo que no se puede usar](storage.es.md#si-no-se-puede-usar-el-archivo). Quien envía lo intenta otra vez por su cuenta |
| Spans de otro entorno o servicio       | Pon `deployment.environment.name` y `service.name` igual que en la credencial                                                                                                                                                                                            |
| Spans sin `service.name`               | Define `OTEL_SERVICE_NAME`, o elige el servicio en la credencial                                                                                                                                                                                                         |
| Spans del futuro, o demasiado antiguos | El reloj de esa máquina va mal, o una cola esperó días                                                                                                                                                                                                                   |
| Todas las operaciones se llaman `GET`  | Falta la instrumentación de tu framework, que es la que conoce la ruta                                                                                                                                                                                                   |
| Un span sin el que lo inició           | Aún puede llegar. O quien llama es una app sin [consentimiento o cabecera](distributed-traces.es.md#cuando-falta-un-lado), o un servicio que no envía aquí sus trazas                                                                                                    |

## Lo que aún no hace

- El [impacto de un incidente](incident-impact.es.md) dice cuántas peticiones fallidas tienen estos spans, pero no los usa para decidir su nivel. A menudo son una muestra, y un backend caído no envía ninguno.
- No recibe métricas, ni envía alertas sobre trazas o registros.
