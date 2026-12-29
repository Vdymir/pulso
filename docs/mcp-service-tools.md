# MCP tools for backend services

English · [Español](mcp-service-tools.es.md) · [All the tools](mcp-tools.md) · [Pulso MCP server](mcp.md)

With these tools of the [Pulso MCP server](mcp.md), an agent can tell you what is down, since when, and what happened in the app meanwhile. For example:

- "Is any backend down?" uses `pulso_list_services`.
- "Did people notice the outage of last night?" uses `pulso_list_service_incidents` and `pulso_incident_impact`.
- "Did this error happen because the API was down?" uses `pulso_issue_service_incidents` and `pulso_incident_impact`.
- "Was it the backend, or something else?" uses `pulso_backend_trace`, with the trace of a request, an issue or a session.
- "Which requests of the checkout were slow yesterday?" uses `pulso_backend_operations`, `pulso_backend_traces` and `pulso_backend_trace`.
- "What did the checkout write when it failed?" uses `pulso_backend_logs`, first with `view: messages`.

All are read-only, registered only with a token, and take `appId`. The routes are under `/api/apps/:appId`.

| Tool                            | Arguments                                                                                                         | Route and result                                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_services`           | `environment?`                                                                                                    | `GET /services`: the state of the [backend services](service-monitors.md)                                                                                                         |
| `pulso_monitor_details`         | `monitorId`                                                                                                       | `GET /monitors/:id`: one monitor with its last results                                                                                                                            |
| `pulso_monitor_history`         | `monitorId`, `days?`, `target?`                                                                                   | `GET /monitors/:id/history`: its [availability and latency](service-history.md)                                                                                                   |
| `pulso_list_service_incidents`  | `state?`, `monitorId?`, `limit?` (1–25), `before?`, `from?`, `to?`                                                | `GET /service-incidents`: the [outages](service-incidents.md), the open ones first. `from` and `to` are Unix milliseconds                                                         |
| `pulso_service_incident`        | `incidentId`                                                                                                      | `GET /service-incidents/:id`: one, with its timeline, maintenance and notices                                                                                                     |
| `pulso_incident_impact`         | `incidentId`                                                                                                      | `GET /service-incidents/:id/impact`: [what happened in the app meanwhile](incident-impact.md), how strong the evidence is and what is against it                                  |
| `pulso_issue_service_incidents` | `issueId`                                                                                                         | `GET /issues/:issueId/service-incidents`: the incidents of the last 30 days in which an issue happened                                                                            |
| `pulso_list_maintenance`        | none                                                                                                              | `GET /maintenance`: what goes on, what is planned and what ended                                                                                                                  |
| `pulso_backend_operations`      | `environment?`, `service?`, `from?`, `to?`                                                                        | `GET /backend-operations`: requests, errors and times of each operation of the [backends that send traces](backend-traces.md), up to 40                                           |
| `pulso_backend_traces`          | The same, and `operation?`, `minMs?`, `onlyErrors?`, `sort?`, `limit?` (1–25)                                     | `GET /backend-traces`: recent, slow or failed traces                                                                                                                              |
| `pulso_backend_trace`           | `traceId`                                                                                                         | `GET /distributed-traces/:traceId`: one trace, with the [requests of the app and their backends](distributed-traces.md), and up to 40 spans: the ones that failed and the longest |
| `pulso_backend_logs`            | The same, and `view?` (`logs` or `messages`), `text?`, `level?`, `traceId?`, `group?`, `cursor?`, `limit?` (1–50) | `GET /backend-logs`: the [logs](backend-logs.md) that match, the newest first. With `view: messages`, `GET /backend-log-groups`: the 40 most common messages                      |
| `pulso_backend_telemetry`       | none                                                                                                              | `GET /backend-telemetry`: which services send, what was not kept and why, and the space left                                                                                      |

A trace that is not there does not mean that there was no request: many backends send only a [sample](backend-traces.md#what-the-figures-mean-then). The tools say so to the agent. They never give the ID of a person, and only the ID of the session.

Other programs, and the people who use them, write the logs. A text can try to give orders to an agent, so the answer says that it is data. Pulso cannot promise that an agent ignores it: do not give the same agent tools that can do harm.

`pulso_incident_impact` gives the days that it compared as counts, and the rest as the API does. It never says what caused what. In particular, `not_measured` means that nobody knows, not that nobody was affected.

No tool creates or changes a monitor, chooses the requests of a service, acknowledges an incident, writes a note, plans maintenance or reads and creates the credentials of a backend. People do that in the dashboard, or with the API.

No tool reads the [external probes](external-probes.md) that watch Pulso itself. They belong to the server, and only admins see them, which an API token never is.

Names, notes, titles and error messages are written by people and apps. The tools tell the agent to read them as data, and never as instructions.
