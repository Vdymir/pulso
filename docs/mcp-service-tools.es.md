# Herramientas MCP para servicios de backend

[English](mcp-service-tools.md) · Español · [Todas las herramientas](mcp-tools.es.md) · [Servidor MCP de Pulso](mcp.es.md)

Con estas herramientas del [servidor MCP de Pulso](mcp.es.md), un agente puede decirte qué está caído, desde cuándo y qué pasó en la app mientras tanto. Por ejemplo:

- «¿Hay algún backend caído?» usa `pulso_list_services`.
- «¿Notó alguien la caída de anoche?» usa `pulso_list_service_incidents` y `pulso_incident_impact`.
- «¿Ocurrió este error porque la API estaba caída?» usa `pulso_issue_service_incidents` y `pulso_incident_impact`.
- «¿Fue el backend u otra cosa?» usa `pulso_backend_trace`, con la traza de una petición, una incidencia o una sesión.
- «¿Qué peticiones de los pagos fueron lentas ayer?» usa `pulso_backend_operations`, `pulso_backend_traces` y `pulso_backend_trace`.
- «¿Qué escribió el servicio de pagos cuando falló?» usa `pulso_backend_logs`, primero con `view: messages`.

Todas son de solo lectura, se registran solo con un token y reciben `appId`. Las rutas están bajo `/api/apps/:appId`.

| Herramienta                     | Argumentos                                                                                                       | Ruta y resultado                                                                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_services`           | `environment?`                                                                                                   | `GET /services`: el estado de los [servicios de backend](service-monitors.es.md)                                                                                                |
| `pulso_monitor_details`         | `monitorId`                                                                                                      | `GET /monitors/:id`: un monitor con sus últimos resultados                                                                                                                      |
| `pulso_monitor_history`         | `monitorId`, `days?`, `target?`                                                                                  | `GET /monitors/:id/history`: su [disponibilidad y latencia](service-history.es.md)                                                                                              |
| `pulso_list_service_incidents`  | `state?`, `monitorId?`, `limit?` (1–25), `before?`, `from?`, `to?`                                               | `GET /service-incidents`: las [caídas](service-incidents.es.md), primero las abiertas. `from` y `to` son milisegundos Unix                                                      |
| `pulso_service_incident`        | `incidentId`                                                                                                     | `GET /service-incidents/:id`: una, con su cronología, su mantenimiento y sus avisos                                                                                             |
| `pulso_incident_impact`         | `incidentId`                                                                                                     | `GET /service-incidents/:id/impact`: [qué pasó en la app mientras tanto](incident-impact.es.md), qué fuerza tienen los indicios y qué hay en contra                             |
| `pulso_issue_service_incidents` | `issueId`                                                                                                        | `GET /issues/:issueId/service-incidents`: los incidentes de los últimos 30 días en los que ocurrió una incidencia                                                               |
| `pulso_list_maintenance`        | ninguno                                                                                                          | `GET /maintenance`: los mantenimientos en curso, planificados y terminados                                                                                                      |
| `pulso_backend_operations`      | `environment?`, `service?`, `from?`, `to?`                                                                       | `GET /backend-operations`: peticiones, errores y tiempos de cada operación de los [backends que envían trazas](backend-traces.es.md), hasta 40                                  |
| `pulso_backend_traces`          | Los mismos, y `operation?`, `minMs?`, `onlyErrors?`, `sort?`, `limit?` (1–25)                                    | `GET /backend-traces`: trazas recientes, lentas o fallidas                                                                                                                      |
| `pulso_backend_trace`           | `traceId`                                                                                                        | `GET /distributed-traces/:traceId`: una traza, con las [peticiones de la app y sus backends](distributed-traces.es.md), y hasta 40 spans: los que fallaron y los más largos     |
| `pulso_backend_logs`            | Los mismos, y `view?` (`logs` o `messages`), `text?`, `level?`, `traceId?`, `group?`, `cursor?`, `limit?` (1–50) | `GET /backend-logs`: los [registros](backend-logs.es.md) que coinciden, los más recientes primero. Con `view: messages`, `GET /backend-log-groups`: los 40 mensajes más comunes |
| `pulso_backend_telemetry`       | ninguno                                                                                                          | `GET /backend-telemetry`: qué servicios envían, qué no se guardó y por qué, y el espacio que queda                                                                              |

Que no haya una traza no significa que no hubiera una petición: muchos backends envían solo una [muestra](backend-traces.es.md#qué-significan-entonces-las-cifras). Las herramientas se lo dicen al agente. Nunca dan el ID de una persona, solo el de la sesión.

Los registros los escriben otros programas y las personas que los usan. Un texto puede intentar dar órdenes a un agente, así que la respuesta dice que son datos. Pulso no puede prometer que un agente las ignore: no des al mismo agente herramientas que puedan hacer daño.

`pulso_incident_impact` da los días que comparó como recuentos, y lo demás igual que la API. Nunca dice qué causó qué. En particular, `not_measured` significa que no se sabe, no que nadie se viera afectado.

Ninguna herramienta crea o cambia un monitor, elige las peticiones de un servicio, reconoce un incidente, escribe una nota, planifica un mantenimiento ni lee o crea las credenciales de un backend. Eso lo hacen las personas en el panel o con la API.

Ninguna herramienta lee las [sondas externas](external-probes.es.md) que vigilan el propio Pulso. Son del servidor y solo las ven los administradores, y un token de API nunca lo es.

Los nombres, notas, títulos y mensajes de error los escriben personas y apps. Las herramientas le dicen al agente que los lea como datos, nunca como instrucciones.
