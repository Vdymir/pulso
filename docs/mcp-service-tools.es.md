# Herramientas MCP para servicios de backend

[English](mcp-service-tools.md) · Español · [Todas las herramientas](mcp-tools.es.md) · [Servidor MCP de Pulso](mcp.es.md)

Con estas herramientas del [servidor MCP de Pulso](mcp.es.md), un agente puede decirte qué está caído, desde cuándo y qué pasó en la app mientras tanto. Por ejemplo:

- «¿Hay algún backend caído?» usa `pulso_list_services`.
- «¿Notó alguien la caída de anoche?» usa `pulso_list_service_incidents` y `pulso_incident_impact`.
- «¿Ocurrió este error porque la API estaba caída?» usa `pulso_issue_service_incidents` y `pulso_incident_impact`.

Todas son de solo lectura, se registran solo con un token y reciben `appId`. Las rutas están bajo `/api/apps/:appId`.

| Herramienta                     | Argumentos                                                         | Ruta y resultado                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_services`           | `environment?`                                                     | `GET /services`: el estado de los [servicios de backend](service-monitors.es.md)                                                                    |
| `pulso_monitor_details`         | `monitorId`                                                        | `GET /monitors/:id`: un monitor con sus últimos resultados                                                                                          |
| `pulso_monitor_history`         | `monitorId`, `days?`, `target?`                                    | `GET /monitors/:id/history`: su [disponibilidad y latencia](service-history.es.md)                                                                  |
| `pulso_list_service_incidents`  | `state?`, `monitorId?`, `limit?` (1–25), `before?`, `from?`, `to?` | `GET /service-incidents`: las [caídas](service-incidents.es.md), primero las abiertas. `from` y `to` son milisegundos Unix                          |
| `pulso_service_incident`        | `incidentId`                                                       | `GET /service-incidents/:id`: una, con su cronología, su mantenimiento y sus avisos                                                                 |
| `pulso_incident_impact`         | `incidentId`                                                       | `GET /service-incidents/:id/impact`: [qué pasó en la app mientras tanto](incident-impact.es.md), qué fuerza tienen los indicios y qué hay en contra |
| `pulso_issue_service_incidents` | `issueId`                                                          | `GET /issues/:issueId/service-incidents`: los incidentes de los últimos 30 días en los que ocurrió una incidencia                                   |
| `pulso_list_maintenance`        | ninguno                                                            | `GET /maintenance`: los mantenimientos en curso, planificados y terminados                                                                          |

`pulso_incident_impact` da los días que comparó como recuentos, y lo demás igual que la API. Nunca dice qué causó qué. En particular, `not_measured` significa que no se sabe, no que nadie se viera afectado.

Ninguna herramienta crea o cambia un monitor, elige las peticiones de un servicio, reconoce un incidente, escribe una nota ni planifica un mantenimiento. Eso lo hacen las personas en el panel o con la API.

Ninguna herramienta lee las [sondas externas](external-probes.es.md) que vigilan el propio Pulso. Son del servidor y solo las ven los administradores, y un token de API nunca lo es.

Los nombres, notas, títulos y mensajes de error los escriben personas y apps. Las herramientas le dicen al agente que los lea como datos, nunca como instrucciones.
