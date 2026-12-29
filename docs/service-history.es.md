# Disponibilidad, latencia y certificados de tus servicios

[English](service-history.md) · Español · [Monitores de servicios](service-monitors.es.md) · [Protocolo](../protocol/monitors.md#history)

Cada [monitor](service-monitors.es.md) guarda cómo le fue con el tiempo: cuánto estuvo activo, cuánto tardaron sus respuestas, por qué fallaron y qué certificado TLS vio. Abre **Configuración › Servicios**, elige **Resultados** en un monitor y mira en **Historial**. Puedes ver 24 horas, 7, 30 o 90 días, o un año. **Ver tabla** da las mismas cifras como texto, y puedes descargarlas en CSV.

No hay que activar nada. Un monitor anterior a esta versión empieza su historial con los 20 resultados que tenía. Pulso aún no envía alertas a partir de nada de esto.

## Qué significa la disponibilidad

> La **disponibilidad** es el tiempo activo entre el tiempo que observaron las comprobaciones. La **cobertura** es cuánto del periodo observaron.

Cada comprobación representa el tiempo desde su resultado hasta la siguiente. Si la siguiente no llega, representa un intervalo, un 5 % más, el tiempo límite del monitor y 5 segundos, y a partir de ahí nadie lo sabe.

| Tiempo        | Cuándo                                                                                                      | Cuenta como       |
| ------------- | ----------------------------------------------------------------------------------------------------------- | ----------------- |
| Activo        | Tras una comprobación que fue bien                                                                          | Activo            |
| Caído         | Tras una comprobación que falló, aunque sea una sola                                                        | Caído             |
| No pudo mirar | Tras una comprobación que habla de Pulso y no del servicio: sin red, sin DNS o dirección bloqueada          | Desconocido       |
| En pausa      | Mientras el monitor está en pausa                                                                           | Desconocido       |
| Sin observar  | Pulso estaba apagado, suspendido o reiniciándose, `PULSO_MONITORS=off`, o las comprobaciones llegaron tarde | Desconocido       |
| Antes         | Antes de que existiera el monitor                                                                           | Fuera del periodo |

El tiempo desconocido nunca es activo ni caído. Por eso la cobertura está siempre junto a la disponibilidad: un 100 % del 12 % del mes no es un buen mes, es un mes que nadie vigiló.

Algunas consecuencias:

- **Es una parte del tiempo, no de las comprobaciones.** Si cambias el intervalo de 10 minutos a 1, los minutos siguientes no pesan diez veces más. Lo mismo vale para las comprobaciones que pides a mano.
- **Un intervalo más corto ve más.** Con una comprobación por hora, una caída de 20 minutos puede pasar sin verse o contar como una hora entera.
- **No es el estado del monitor.** El estado necesita varios fallos seguidos para ser **Caído**. La disponibilidad cuenta desde el primero.
- **No hay porcentaje con menos de 20 comprobaciones que digan algo, ni con menos del 10 % del periodo observado.** Parecería exacto sin serlo. Los tiempos siguen ahí.
- 99,9996 % se muestra como 99,999 %: nunca se redondea hasta 100 %.

Tras un reinicio no se cuenta nada dos veces, y la comprobación que estaba en marcha no cuenta.

## Cuando cambia el monitor

Si cambias lo que consulta (URL, método, tiempo límite, estado o texto esperado, redirecciones), su historial empieza otra parte, porque trata de otra cosa. Las partes nunca se suman: elige cuál ver en **Qué consultaba**. Un nombre nuevo no empieza otra parte.

**Qué cambió** muestra esas ediciones, los intervalos nuevos, las pausas y cuándo pasó el monitor a activo, caído o desconocido tras una comprobación. También pasa a desconocido por sí solo cuando dejan de llegar resultados: eso no está en la lista, pero se ve como tiempo sin observar.

## Tiempo de respuesta

El **p50** es el tiempo que mejoran la mitad de las comprobaciones, y el **p95**, el que mejoran el 95 %. Solo incluyen las que fueron bien: un tiempo agotado solo mediría el tiempo límite.

Cada comprobación abre una conexión nueva, así que su tiempo incluye DNS, conexión, TLS, redirecciones y respuesta, medido desde tu servidor de Pulso. Quienes usan tu app están en otro sitio y reutilizan conexiones: compáralo consigo mismo, no con lo que notan esas personas.

- Los percentiles de un periodo largo salen de todas sus comprobaciones. No son una media de los de cada día. Pueden desviarse hasta un 2,5 %, más 1 ms por el redondeo.
- Con pocas comprobaciones, el p95 se acerca a la más lenta.
- No se separa el tiempo de cada fase. Una comprobación puede probar varias direcciones y seguir redirecciones, así que no hay un único tiempo de DNS o de conexión que mostrar.

## Certificados

Con `https`, Pulso anota el certificado de cada comprobación: si es válido, sus fechas y cuándo lo vio por primera vez. Una renovación se ve como una fecha nueva. Desde 14 días antes de que caduque, o cuando no es válido, lo dice la lista de monitores.

| Motivo                         | Significado                                                                |
| ------------------------------ | -------------------------------------------------------------------------- |
| Caducó                         | Caducó él o un certificado que lo firma. Mira la fecha para distinguirlos  |
| Aún no es válido               | No ha llegado su primer día, o el reloj del servidor está mal              |
| Es de otro nombre              | No incluye el host de la URL                                               |
| Está firmado por sí mismo      | No lo firmó ninguna autoridad                                              |
| Pulso no confía en quien firma | Una autoridad privada, o el servidor no envía los certificados intermedios |
| No es válido                   | Cualquier otro motivo, como un uso que no es el de un servidor web         |

- Un certificado no válido es siempre una comprobación fallida, y la petición nunca se envía.
- Si las redirecciones pasan por varios hosts, es el que no es válido o, si no, el que caduca antes. Pulso dice cuándo es de una redirección.
- Con `http` no hay ninguno. Cuando cambias lo que consulta el monitor, Pulso olvida el anterior.
- Es lo que vio la última comprobación. Si varias máquinas responden con certificados distintos, puede cambiar de una comprobación a otra.
- Pulso guarda las fechas y el hash del certificado, no sus nombres ni quién lo emitió.

Cuando se rechaza un certificado, la conexión se cierra sin decir sus fechas. Para saberlas, Pulso hace una negociación TLS más con la misma dirección que ya comprobó, no envía nada por ella y la cierra. Tarda como máximo 3 segundos dentro del tiempo límite, cuenta como una petición y se hace como mucho una vez por hora mientras el motivo sea el mismo.

## Días y horas

Las horas y los días son los de UTC, sea cual sea tu zona horaria, y los gráficos y la tabla lo dicen. Los cambios de hora no alargan ni acortan ningún día. Las fechas de los cambios y de los certificados están en tu hora. Hasta 7 días se ven hora a hora, y los periodos más largos, día a día.

## Cuánto se guarda

Lo elige quien administra el servidor para todos sus monitores, de 7 a 1.095 días:

```sh
PULSO_MONITOR_HISTORY_DAYS=365
```

Por defecto es un año. Las horas se guardan 9 días, y los días, todo el tiempo. Lo más antiguo se borra cada hora. Elegir menos días borra el resto en el siguiente arranque, y no se puede deshacer.

Un monitor ocupa unos 250 KiB al año cuando comprueba cada minuto, y nunca mucho más. Los 300 monitores que un servidor puede comprobar cada minuto ocupan unos 75 MiB con un año, y 193 MiB con los tres años que son el máximo. Si el disco es pequeño, elige menos días.

Borrar un monitor, su servicio o la app borra su historial. Las [copias de seguridad](https://pulso.vdymirlabs.com/es/docs/deploy/#copias-de-seguridad) lo incluyen, y tras restaurar una, el tiempo desde la copia aparece sin observar. No dice nada sobre personas, así que no forma parte de la exportación de un usuario.

## Con la API

```sh
curl -H "authorization: Bearer $PULSO_API_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/monitors/$MONITOR_ID/history?days=30"
```

Puede leerlo cualquier token con el alcance `read`. Todos los campos están en el [protocolo](../protocol/monitors.md#history). Los agentes de IA tienen la [herramienta MCP](mcp-tools.es.md) `pulso_monitor_history`.
