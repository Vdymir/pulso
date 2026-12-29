# Incidentes, mantenimiento y avisos de tu backend

[English](service-incidents.md) · Español · [Monitores de servicios](service-monitors.es.md) · [Alertas](alerts.es.md) · [Protocolo](../protocol/service-incidents.md)

Cuando un [monitor](service-monitors.es.md) se cae, Pulso anota un **incidente**: cuándo empezó, qué vieron las comprobaciones, quién se ocupa y cuándo se recuperó. Puede avisarte por los mismos [destinos](alert-destinations.es.md) que las demás alertas. Los ves en **Configuración › Servicios**.

**No se avisa a nadie hasta que crees una regla.** Consulta [Recibe avisos](#recibe-avisos).

## Qué es un incidente

Un incidente es una caída de un monitor. Dos monitores de un servicio comprueban cosas distintas y uno puede recuperarse antes que el otro, así que cada uno tiene su incidente. Lo que cae a la vez se avisa en un solo mensaje.

| Momento      | Cuál es                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------- |
| Inicio       | El primer fallo seguido, no la comprobación que lo confirmó                               |
| Final        | El primer acierto seguido, no la comprobación que lo confirmó                             |
| Visto caído  | El tiempo entre los dos, sin el que estuvo activo entre medias ni el que nadie miraba     |
| Sin observar | Pulso estaba parado, dormido o no podía mirar. No es activo ni caído, y se muestra aparte |

Las horas son las de las comprobaciones. Con una cada minuto, la caída pudo empezar hasta un minuto antes.

También guarda la última comprobación que fue bien, la primera y la última respuesta, y cuántas fallaron por cada motivo. Como en los monitores, nunca guarda cuerpos, cabeceras ni direcciones.

**Si vuelve a caer pronto.** Cuando el primer fallo nuevo llega menos de 30 minutos después de la recuperación, sigue el mismo incidente, y dice cuántas veces pasó. Después de ese tiempo es uno nuevo.

**Sin una recuperación.** A veces nadie ve que se recupere. Entonces el incidente termina en el último fallo y dice por qué:

| Qué pasa                                        | El incidente                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| Se pone en pausa el monitor                     | Termina                                                             |
| Cambias lo que consulta el monitor, como la URL | Termina. El nuevo objetivo empieza de cero                          |
| Se borra el monitor o su servicio               | Termina, y sigue en la lista con los nombres que tenía              |
| Cambias un nombre, el intervalo o los fallos    | Sigue                                                               |
| Pulso se reinicia, se duerme o pierde la red    | Sigue como **desconocido** hasta que una comprobación diga más      |
| No hay resultados durante 24 horas              | Termina. Con un intervalo de más de 8 horas, espera tres intervalos |
| `PULSO_MONITORS=off`                            | Se queda como desconocido                                           |

**No puedes cerrarlo a mano.** Eso escondería una caída que continúa. Para que no haya recordatorios, reconócelo. Si ya nadie debe vigilar el monitor, ponlo en pausa.

Un incidente dice lo que vio el servidor de Pulso, no si tus usuarios lo notaron. Por eso nunca se convierte en una [incidencia externa](release-recommendations.es.md), la que anota una persona y que frena los veredictos sobre versiones y correcciones. Si una caída explica los errores de una versión, anota una. Su página también muestra [qué pasó en la app mientras tanto](incident-impact.es.md), y cuánto dice eso.

## Ocúpate de él

- **Reconocer** dice que te ocupas, y detiene los recordatorios. Se queda la primera persona, y cualquiera puede quitarlo. Un incidente terminado no se puede reconocer.
- **Las notas** cuentan lo que encontraste: hasta 20 por incidente, de 500 caracteres. No se editan, solo se borran. No se envían en las alertas, pero puede leerlas cualquiera que vea la app, así que no escribas secretos ni datos personales.

Las dos cosas necesitan permiso para editar la app (`write`) y quedan en el [registro de actividad](audit-log.es.md), sin el texto de las notas.

**Trazas del backend en ese momento** abre las [trazas](backend-traces.es.md) que el servicio envió mientras tanto, y **Registros de ese momento**, sus [registros](backend-logs.es.md), si los envía. Ocurrieron a la vez, y eso no demuestra que sean la causa.

## Planifica un mantenimiento

Un mantenimiento evita que Pulso avise mientras trabajas. Elige **Nuevo mantenimiento**, un servicio entero o un monitor, y cuándo termina. Puede empezar ahora o hasta un año más tarde, y durar hasta 14 días. **Las horas están en UTC**, y la página lo indica. Hace falta permiso para gestionar la app (`manage`).

Mientras dura:

- **Las comprobaciones siguen**, y los incidentes se anotan, marcados como empezados en mantenimiento.
- **No se avisa a nadie** de una caída ni de un certificado. Sí se avisa de la recuperación de una caída que ya se había contado.
- **La disponibilidad no cambia.** El [historial](service-history.es.md) dice lo que vieron las comprobaciones, con mantenimiento o sin él.

**Si algo sigue fallando cuando termina, recibes el aviso** con la primera comprobación que falle después. Un fallo anterior al final no basta, porque el trabajo pudo arreglarlo.

Puedes cambiarlo hasta que termine, pero no lo que ya pasó. **Terminar ya** acaba uno en curso, y **Cancelar** borra uno que no empezó. Si dos personas cambian el mismo, a la segunda se le pide que lo abra de nuevo.

## Recibe avisos

En **Configuración › Alertas**, crea una regla y elige **Servicios del backend** en **Avisar de**. Admite cualquier destino menos GitHub Issues y Jira, donde quedarían tickets que nadie cierra.

| Ajuste        | Por defecto        | Qué hace                                           |
| ------------- | ------------------ | -------------------------------------------------- |
| Entorno       | Todos los entornos | Solo los servicios de ese, como `production`       |
| Recordatorios | Sí                 | Mientras nadie lo reconozca: a las 1, 6 y 24 horas |
| Certificados  | Sí                 | Avisa de los [certificados TLS](#certificados)     |

```sh
curl -X POST -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d '{ "name": "Backend", "kind": "service", "destinations": ["slack-alertas"], "environment": "production" }' \
  "https://pulso.example.invalid/api/apps/$APP_ID/alerts"
```

- **Un mensaje cuando cae y otro cuando se recupera.** Si termina sin una recuperación, el mensaje dice que nadie lo sabe.
- **Como mucho un mensaje de cada tipo cada 3 minutos**, por regla y destino. Enumera hasta 5 monitores y dice cuántos son.
- **Nunca una recuperación sola.** Si un destino rechazó el mensaje de la caída, no recibe el de la recuperación. Si ese mensaje aún esperaba un reintento y el servicio se recuperó, solo se envía la recuperación, con las dos horas.
- **Mientras sube y baja**, sabes que cayó, se recuperó y volvió a caer. Después, la recuperación se avisa cuando dura 30 minutos.
- Una caída corta que termina antes de que su mensaje esté listo no se avisa. Está en la lista.
- Una regla nueva avisa enseguida de lo que está caído ahora.

Los mensajes salen cada 30 segundos y se reintentan [como los demás](alerts.es.md#envío-deduplicación-y-reintentos). Un reinicio no repite ni olvida nada.

### Certificados

Una regla avisa 14, 7, 3 y 1 días antes de que caduque un certificado, cuando caduca y cuando [no es válido](service-history.es.md). Cada aviso sale una vez por certificado, y uno nuevo empieza de cero. De un certificado hecho para durar poco solo se avisa en el último tercio de su vida. No se dice nada de los monitores en pausa, en mantenimiento o sin comprobaciones recientes.

## Lo que Pulso no puede decirte

**Pulso no puede avisarte de que su propia máquina o su red se ha caído**, porque es quien envía los mensajes. Una [sonda externa](external-probes.es.md), en otra máquina, sí puede. Cuando vuelve:

- Todos los monitores se comprueban en menos de un minuto, y entonces se avisa de lo que está caído.
- Un incidente abierto sigue, o termina con el primer acierto. El tiempo entre medias aparece como sin observar.
- Los mensajes que esperaban se envían, salvo los que ya no son ciertos.

## Con la API y agentes de IA

| Ruta, bajo `/api/apps/:appId`                           | Permiso  | Qué hace                                                                                         |
| ------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `GET /service-incidents`                                | `read`   | Primero los abiertos. `state`, `monitor`, `limit` (1–50), `before`, `from` y `to` son opcionales |
| `GET /service-incidents/:id`                            | `read`   | Uno, con su cronología, su mantenimiento y sus avisos                                            |
| `GET /service-incidents/:id/impact`                     | `read`   | [Qué pasó en la app mientras tanto](incident-impact.es.md)                                       |
| `PUT` o `DELETE /service-incidents/:id/acknowledgement` | `write`  | Lo reconoce, o quita el reconocimiento                                                           |
| `POST /service-incidents/:id/notes`                     | `write`  | `{ "text": "…" }`                                                                                |
| `DELETE /service-incidents/:id/notes/:noteId`           | `write`  | Borra una nota                                                                                   |
| `GET /maintenance`                                      | `read`   | Los que están en curso, los planificados y los últimos 50 terminados                             |
| `POST /maintenance`, `PUT` o `DELETE /maintenance/:id`  | `manage` | Crea, cambia, o termina y cancela uno                                                            |

Esto empieza ahora una hora de mantenimiento, por ejemplo antes de un despliegue:

```sh
curl -X POST -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d "{ \"serviceId\": \"$SERVICE_ID\", \"endsAt\": $(( ($(date +%s) + 3600) * 1000 )), \"note\": \"Despliegue\" }" \
  "https://pulso.example.invalid/api/apps/$APP_ID/maintenance"
```

Los agentes pueden leerlo todo con las [herramientas MCP](mcp-service-tools.es.md) `pulso_list_service_incidents`, `pulso_service_incident` y `pulso_list_maintenance`. No pueden reconocer, escribir notas ni planificar mantenimientos: lo primero dice que se ocupa una persona, y lo último silencia mensajes.

## Cuánto se guarda

Los incidentes y mantenimientos terminados se guardan tanto como el historial de los monitores, `PULSO_MONITOR_HISTORY_DAYS`, un año por defecto. Una app conserva sus 2.000 incidentes terminados más recientes y 500 mantenimientos. Los incidentes abiertos nunca se borran. Un incidente conserva los 60 cambios más recientes de su cronología, además de las notas.

Borrar la app los borra todos, y las [copias de seguridad](https://pulso.vdymirlabs.com/es/docs/deploy/#copias-de-seguridad) los incluyen. Si restauras una copia en otra máquina, pon `PULSO_MONITORS=off`, o también enviará mensajes.

**Al actualizar desde una versión sin incidentes**, Pulso abre uno por cada monitor que ya estaba caído. Si ya no tiene el primer fallo, dice que empezó entonces **o antes**. No se envía ningún mensaje, porque aún no hay ninguna regla de servicios.
