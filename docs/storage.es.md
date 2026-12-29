# Dónde guarda Pulso los datos y cuántos caben

[English](storage.md) · Español · [Configuración](configuration.es.md) · [Despliegue](https://pulso.vdymirlabs.com/es/docs/deploy/) · [Qué guarda Pulso](stored-data.es.md)

Pulso guarda sus datos en dos archivos SQLite:

| Archivo       | En Docker                  | Qué contiene                                                                                                                                         | Ruta                                                                                             |
| ------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Base de datos | `/data/pulso.db`           | Todo lo que envían las apps, los ajustes, el equipo, las credenciales y el registro de actividad                                                     | `DATABASE_PATH`                                                                                  |
| Telemetría    | `/data/pulso-telemetry.db` | Solo las [trazas](backend-traces.es.md) y los [registros](backend-logs.es.md) de tus backends. Si ningún backend los envía, está casi vacío (100 KB) | `PULSO_TELEMETRY_PATH`. Sin ella, junto a la base y con su nombre: `x.db` tiene `x-telemetry.db` |

Cada uno tiene además un archivo `-wal` y otro `-shm` mientras Pulso está en marcha. Forman parte de él: nunca borres, muevas ni copies uno sin los otros. Los archivos de las [actualizaciones OTA](ota.es.md) van aparte.

Los backends pueden enviar en un minuto más que las apps en un día. Con su propio archivo y su propio hilo, las apps apenas lo notan. Si el archivo de telemetría falta, está dañado o está lleno, las apps siguen enviando y el resto del panel funciona. Esa parte dice qué le pasa.

## Mira cuánto ocupa

Los administradores abren **Seguridad** y después **Sistema**:

- **Espacio**: qué tiene cada archivo, el espacio libre, cuánto creció cada día y para cuántos días queda sitio. Necesita lecturas de 3 días. Da un intervalo, según los últimos días y las últimas dos semanas, porque una semana con mucho uso no es una tendencia. El espacio que SQLite vuelve a usar cuenta como sitio.
- **Qué ocupa el espacio**: por tipo de dato y por app, cuando eliges **Calcular**. Son estimaciones a partir de una muestra de filas y pueden desviarse en torno a un 15 %.

Avisa cuando queda libre menos del 20 % del volumen o el WAL de la base supera 1 GiB, y marca un riesgo por debajo del 5 % o cuando el WAL ya no cabe en el espacio libre. También avisa cuando queda sitio para menos de 21 días, y marca un riesgo con menos de 5. **Recomendaciones** muestra también estas últimas comprobaciones. Los scripts llaman a `GET /api/system` y `GET /api/system/storage` con `ADMIN_TOKEN`.

Para tu propio monitor, `GET /health?background=1` incluye `"disk"`: `ok`, `low` cuando rechaza telemetría, o `full` cuando las apps tienen que esperar. El estado sigue siendo 200.

## Cuando se llena el disco

SQLite necesita sitio incluso para borrar. Por eso Pulso deja libre una **reserva** y detiene primero lo que menos importa:

| Espacio libre               | Qué hace Pulso                                                                                                                                                                          |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Menos de 3 veces la reserva | De los registros de los backends solo guarda los errores                                                                                                                                |
| Menos de 2 veces la reserva | No acepta trazas ni registros. Responde 503 y los backends los envían de nuevo                                                                                                          |
| Menos que la reserva        | Rechaza también eventos, comentarios, encuestas, webhooks de RevenueCat y subidas, con un 503 antes de leerlos. Los SDK guardan su cola y lo intentan de nuevo al cabo de 1 o 2 minutos |

La reserva es de 256 MB, o el 5 % del volumen si es menos. Cámbiala con `PULSO_DISK_RESERVE_MB`. Con `0`, Pulso solo se detiene después de que falle una escritura. El panel, los flags y las definiciones de encuestas siguen funcionando con ese espacio.

Pulso mira el disco cada 5 segundos y sigue por su cuenta cuando hay un 10 % más de lo que lo detuvo. No se pierde nada de lo que ya había guardado. **Sistema** dice desde cuándo rechaza y cuántas peticiones. Aun así, las colas de los SDK son pequeñas: cuando se llenan, descartan los eventos más antiguos.

Si cada archivo está en su propio disco, cada uno sigue el suyo. Un disco de telemetría lleno nunca detiene a las apps.

## Límites

| Qué                                                 | Límite                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Trazas y registros de backends                      | [2.048 MB y 7 días](backend-traces.es.md#límites), y [1.024 MB y 3 días](backend-logs.es.md#límites), además de su ritmo |
| Eventos de las apps                                 | Ninguno, salvo que definas un [límite de ingesta](https://pulso.vdymirlabs.com/es/docs/deploy/#límites-de-ingesta)       |
| Antigüedad de los datos de las apps                 | Ninguna, salvo que definas la [conservación](privacy.es.md#conservación) de cada app                                     |
| Combinaciones de SDK, versión y plataforma listadas | 200 por app. El resto cuenta junto como **Otras combinaciones**, y una que lleva 30 días sin enviar deja su sitio a otra |
| Plataformas en los informes de versiones            | Las 20 más comunes. El informe dice cuántas quedan fuera                                                                 |

La clave pública está dentro de tu app, así que cualquiera puede inventar con ella eventos, nombres y versiones. Los informes siguen siendo pequeños llegue lo que llegue, pero solo el límite de ingesta y la conservación impiden que el archivo crezca. Define ambos.

## El espacio que vuelve

Lo que caduca deja sitio que SQLite vuelve a usar. El archivo de telemetría además se lo devuelve al disco, poco a poco, después de cada limpieza. La base de datos solo lo devuelve si la creó una versión que ya tiene este archivo. Una más antigua deja de crecer, pero no encoge. Para reducirla, [haz una copia de seguridad y restáurala](https://pulso.vdymirlabs.com/es/docs/deploy/#restaura-una-copia) con Pulso detenido: la copia no tiene huecos. Necesitas espacio libre para la copia.

## Copias de seguridad

Las [copias programadas](https://pulso.vdymirlabs.com/es/docs/deploy/#copias-de-seguridad) y el comando `create` copian la base de datos. **No incluyen las trazas ni los registros de los backends**, que caducan en días y pueden ocupar más que todo lo demás. Define `PULSO_BACKUP_TELEMETRY=on` para incluirlos, en un segundo archivo junto al primero: `pulso-20261221T160000Z.db` y `pulso-20261221T160000Z-telemetry.db`. Muévelos siempre juntos.

Qué hace `restore` con la telemetría:

| La copia                                            | Qué pasa con la telemetría actual                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Tiene su `-telemetry.db`                            | Se sustituye, y la anterior queda al lado como `pulso-telemetry.db.before-restore-…`  |
| No lo tiene                                         | Se queda como está                                                                    |
| Es de antes de que la telemetría tuviera su archivo | Se aparta de la misma forma, y Pulso mueve la que hay dentro de la copia al arrancar  |
| Lo tiene, pero dañado                               | No se restaura nada. Añade `--without-telemetry` para restaurar solo la base de datos |

Si no se puede copiar la telemetría, la copia de la base se hace igualmente, y **Seguridad** dice que está incompleta.

Una copia hecha antes de borrar a una persona aún tiene sus datos, en ambos archivos. Repite los [borrados](privacy.es.md#solicitudes-de-acceso-portabilidad-y-supresión) después de restaurar. Si conservas la telemetría actual, lo que se borró de ella sigue borrado.

## Mueve la telemetría a otro disco

Un disco más grande o más lento es un buen sitio para ella. Una unidad de red no lo es: SQLite necesita los bloqueos y la memoria compartida de un disco local. En Docker, monta una carpeta en la que pueda escribir el UID 1000, en un archivo como `compose.telemetry.yml`:

```yaml
services:
  pulso:
    environment:
      PULSO_TELEMETRY_PATH: /telemetry/pulso-telemetry.db
    volumes:
      - /mnt/big-disk/pulso:/telemetry
```

Añádelo a `COMPOSE_FILE` en `.env` y mueve el archivo con Pulso detenido:

```sh
docker compose stop pulso
docker compose run --rm pulso sh -c 'mv /data/pulso-telemetry.db* /telemetry/'
docker compose up -d
```

Si no lo mueves, Pulso empieza un archivo vacío y lo avisa durante 7 días. Si la carpeta no existe, por ejemplo porque el disco no está montado, Pulso no la crea: arranca sin la telemetría y la recupera cuando vuelve el disco.

## Si no se puede usar el archivo

Las apps no lo notan. Los backends reciben un 503 y lo intentan de nuevo. Mira **Sistema** o el registro del servidor:

| Problema          | Qué hacer                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Falta su carpeta  | Monta el disco o corrige `PULSO_TELEMETRY_PATH`                                                                                      |
| Está dañado       | Detén Pulso y aparta el archivo junto con sus `-wal` y `-shm`. El siguiente empieza vacío. Pulso nunca borra ni sustituye uno dañado |
| Está bloqueado    | Cierra el otro programa que lo tiene abierto                                                                                         |
| No se puede abrir | Comprueba que el UID 1000 puede escribir en el archivo y en su carpeta                                                               |

Mientras no se pueda usar, borrar a una persona responde 503 y no borra nada, para que no quede una mitad. Eliminar una app funciona, y sus trazas y registros se borran cuando vuelve el archivo. **Sistema** muestra lo pendiente. Un servidor que nunca recibió trazas ni registros borra como siempre.

## Subir y bajar de versión

Si una versión anterior guardaba las trazas y los registros en la base de datos, el primer arranque de esta los mueve en segundo plano, empezando por los más recientes. Mientras tanto las apps pueden enviar, a las búsquedas pueden faltarles los más antiguos y **Sistema** dice cuántos quedan. Si Pulso se detiene a mitad, continúa en el siguiente arranque. No se borra nada de un archivo antes de que esté a salvo en el otro.

Para volver atrás, restaura la copia de antes de actualizar. Si arrancas una versión anterior sin eso, no ve el archivo de telemetría: crea tablas vacías en la base y las llena de nuevo. Cuando vuelves a actualizar, Pulso junta ambas.

## Cuándo Pulso no es el sitio adecuado

Pulso sirve para las trazas y los registros que explican qué les pasa a tus apps, durante unos días. Lo medimos con el servidor entero, 1 millón de eventos, 2 millones de spans y 2 millones de registros, en un portátil de 10 núcleos. Durante 25 segundos, una app envió 20 eventos cada 20 ms, los backends enviaron 9.600 spans y 4.800 registros por segundo, lo máximo que admiten los límites por defecto, alguien buscó sin parar y Pulso borró lo caducado. Es la mediana de 3 pasadas, 2 sin backends, que variaron bastante:

|                                          | Todo en un archivo, como antes | Dos archivos y dos hilos | Sin backends |
| ---------------------------------------- | ------------------------------ | ------------------------ | ------------ |
| La mitad de las peticiones de la app     | 34 ms                          | 4 ms                     | 5 ms         |
| 95 de cada 100                           | 588 ms                         | 53 ms                    | 39 ms        |
| 99 de cada 100                           | 840 ms                         | 262 ms                   | 161 ms       |
| Spans y registros guardados a la primera | 35 %                           | 73 %                     |              |

Al resto se le respondió 503, y los backends lo envían de nuevo. Un segundo archivo en el mismo hilo, o un segundo hilo en el mismo archivo, no bastaba: con el ritmo máximo, las apps esperaban más de un segundo en 5 de cada 100 peticiones. En el mismo disco, ambos archivos siguen compartiendo su velocidad.

Piensa en un almacén hecho para esto, como ClickHouse con un panel de OpenTelemetry, cuando se cumpla algo de esto:

- Guardas más de unos 5.000 spans y registros por segundo durante todo el día. A 185 bytes por span, 7 días así son más de 500 GB.
- Quieres conservarlos meses, o más de unos 50 GB. Aquí las búsquedas leen por hora y servicio, y con todo lo demás se vuelven lentas.
- Necesitas buscar por cualquier atributo o hacer gráficos con ellos. Pulso guarda una lista corta a propósito.

Cuesta otro servicio que ejecutar, actualizar, proteger y copiar, con algunos gigabytes de memoria para él, y el borrado de una persona también tiene que llegar allí. DuckDB o archivos Parquet en S3 son más baratos, pero sirven para datos que se escriben en bloques grandes y no cambian nunca: aquí los spans llegan de pocos en pocos, se buscan segundos después y hay que poder borrarlos uno a uno. Para los volúmenes de arriba SQLite hace el trabajo sin nada de eso, así que Pulso no los ofrece.

No tienes que elegir uno: el Collector de OpenTelemetry puede enviarlo todo a ese almacén y [una muestra](backend-traces.es.md#envía-solo-una-parte-el-muestreo) a Pulso.
