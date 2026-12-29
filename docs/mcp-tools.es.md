# Herramientas del servidor MCP

[English](mcp-tools.md) · Español · [Servidor MCP de Pulso](mcp.es.md) · [Planes de seguimiento](../protocol/README.md)

Todas las herramientas del [servidor MCP de Pulso](mcp.es.md), con sus argumentos y su ruta de la API. Con ellas, un agente de IA puede integrar Pulso y responder preguntas sobre tus apps.

Pregunta con tus palabras y el agente elige las herramientas. Por ejemplo:

- «¿Cómo van mis apps esta semana?» empieza por `pulso_portfolio`.
- «¿Qué fallo afecta a más gente y por qué ocurre?» usa `pulso_list_issues` y `pulso_issue_diagnostic`.
- «¿La 3.2.1 va mejor que la 3.2.0?» usa `pulso_release_health` y `pulso_performance_by_release`.
- «¿Dónde se pierde la gente antes de suscribirse?» usa `pulso_top_events`, `pulso_funnel` y `pulso_paths`.

## Herramientas de integración

Siempre disponibles, sin token:

| Herramienta                    | Argumentos                                                                            | Resultado                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_integration_guide`      | `platform`: `web`, `react-native`, `expo`, `swift`, `android`, `flutter` o `kmp`      | Markdown con los pasos de instalación, inicialización, seguimiento, consentimiento, errores y fallos, y envío y ciclo de vida, con código |
| `pulso_validate_tracking_plan` | `plan`: cadena JSON u objeto con el formato de [events.json](../protocol/events.json) | `{ valid, events, warnings? }` o `{ valid: false, errors, warnings? }` con cada evento no válido                                          |
| `pulso_generate_typed_events`  | `plan`, `language`: `typescript`, `swift`, `kotlin`, `kmp` o `dart`                   | Nombre de archivo y ejemplo de uso, y después el código exacto que escribe `bun protocol/generate-events.mjs`                             |
| `pulso_send_test_event`        | `publicKey` (`pk_…`), `name` (por defecto `pulso_test`)                               | `{ accepted, status, counts, event }`. Envía un evento `track` del protocolo v1 a `POST /v1/ingest` como SDK `pulso-mcp`                  |

Las dos herramientas de planes añaden `warnings` no bloqueantes, solo cuando hay alguno, para eventos reservados (`campaign_open` y los eventos de autocapture), propiedades que la ingesta descarta en ellos y tipos incompatibles, con el mismo texto que `bun protocol/events.mjs`. `pulso_generate_typed_events` los devuelve como un tercer bloque de texto después del código.

## Herramientas de datos

Son de solo lectura y solo se registran con un token. `days?` siempre va de 1 a 365 y es 30 por defecto.

### Apps, uso e ingresos

| Herramienta                 | Argumentos                                                                                                                                                                      | Ruta de la API del panel                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_apps`           | ninguno                                                                                                                                                                         | `GET /api/apps`, solo las apps del token y sus [módulos](modules.es.md), sin secretos de webhook                                       |
| `pulso_portfolio`           | `days?`                                                                                                                                                                         | `GET /api/portfolio`: usuarios, sesiones, tasas sin fallos, errores e ingresos de todas las apps del token                             |
| `pulso_app_overview`        | `appId`, `days?` (1–365, por defecto 30)                                                                                                                                        | `GET /api/apps/:appId/overview`                                                                                                        |
| `pulso_top_events`          | `appId`, `days?`                                                                                                                                                                | `GET /api/apps/:appId/events`: los 100 eventos y las 100 pantallas más frecuentes                                                      |
| `pulso_event_details`       | `appId`, `name`, `prop?`, `days?`                                                                                                                                               | `GET /api/apps/:appId/events/:name`: recuento diario, nombres de las propiedades y los 20 valores más frecuentes de `prop`             |
| `pulso_retention`           | `appId`, `weeks?` (2–26, por defecto 8)                                                                                                                                         | `GET /api/apps/:appId/retention`: cohortes semanales                                                                                   |
| `pulso_funnel`              | `appId`, `steps` (2–10), `days?`, `windowHours?` (1–2160, por defecto 24), `mode?`: `closed` u `open`, `by?`: `platform` o `app_version`                                        | `POST /api/apps/:appId/funnel`, o `/funnel/breakdown` con `by`. Solo lectura                                                           |
| `pulso_paths`               | `appId`, `event`, `where?`, `direction?`: `forward` o `backward`, `depth?` (1–6, por defecto 3), `branches?` (1–10, por defecto 5), `kind?`: `all`, `screen` o `track`, `days?` | `POST /api/apps/:appId/paths`, como mucho 150 nodos. Solo lectura                                                                      |
| `pulso_revenue`             | `appId`, `days?`, `sandbox?`                                                                                                                                                    | `GET /api/apps/:appId/revenue`, sin las compras individuales                                                                           |
| `pulso_ltv`                 | `appId`, `group?`: `week`, `month` o `platform`, `cohort?`, `from?`, `to?` (AAAA-MM-DD)                                                                                         | `GET /api/apps/:appId/revenue/ltv`: ingresos netos por usuario según los días desde su primera sesión                                  |
| `pulso_list_cohorts`        | `appId`                                                                                                                                                                         | `GET /api/apps/:appId/cohorts`: nombres y condiciones, sin los miembros                                                                |
| `pulso_list_feedback`       | `appId`, `status?`: `new`, `planned`, `done` o `dismissed`, `limit?` (1–200, por defecto 50)                                                                                    | `GET /api/apps/:appId/feedback`, sin correos ni capturas de pantalla                                                                   |
| `pulso_list_reports`        | `appId`                                                                                                                                                                         | `GET /api/apps/:appId/reports`: informes personalizados compartidos                                                                    |
| `pulso_report_results`      | `appId`, `reportId`                                                                                                                                                             | `GET /api/apps/:appId/reports/:reportId/data`: los datos de cada widget                                                                |
| `pulso_live_events`         | `appId`                                                                                                                                                                         | `GET /api/apps/:appId/live`, los últimos 50 eventos                                                                                    |
| `pulso_sdk_health`          | `appId`                                                                                                                                                                         | `GET /api/apps/:appId/sdk-health`                                                                                                      |
| `pulso_list_flags`          | `appId`                                                                                                                                                                         | `GET /api/apps/:appId/flags`                                                                                                           |
| `pulso_check_tracking_plan` | `appId`, `plan` (cadena JSON u objeto, de 1 a 200 eventos de hasta 50 propiedades), `days?` (1–90, por defecto 30)                                                              | `POST /api/apps/:appId/plan-check` con `{ plan, days? }`: eventos ausentes, desvíos de propiedades y eventos inesperados. Solo lectura |

### Errores, versiones y rendimiento

| Herramienta                     | Argumentos                                                               | Ruta de la API del panel                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_issues`             | `appId`, `days?`, `status?`: `open`, `regressed`, `resolved` o `ignored` | `GET /api/apps/:appId/issues`                                                                                                       |
| `pulso_issue_details`           | `appId`, `issueId`, `days?`                                              | `GET /api/apps/:appId/issues/:issueId`: la última aparición con su traza legible, y las versiones, plataformas y usuarios afectados |
| `pulso_issues_affecting_payers` | `appId`, `days?`                                                         | `GET /api/apps/:appId/payer-alerts`: las 5 incidencias abiertas que afectan a más compradores                                       |
| `pulso_release_health`          | `appId`, `days?`                                                         | `GET /api/apps/:appId/release-health`: adopción, tasas sin fallos y veredicto por versión                                           |
| `pulso_performance`             | `appId`, `days?`                                                         | `GET /api/apps/:appId/performance`: arranque, pantallas, HTTP y métricas propias                                                    |
| `pulso_performance_by_release`  | `appId`, `name?` (por defecto `app.start`), `days?`                      | `GET /api/apps/:appId/performance/releases`: una métrica por versión y actualización OTA                                            |
| `pulso_list_traces`             | `appId`, `name?`, `sort?`: `recent` o `slow`, `days?`                    | `GET /api/apps/:appId/traces`: hasta 50 trazas                                                                                      |
| `pulso_trace_details`           | `appId`, `traceId`                                                       | `GET /api/apps/:appId/traces/:traceId`: sus spans, 200 máximo                                                                       |

Las trazas de error son legibles si subiste los source maps o símbolos de la app. Horas en milisegundos epoch y días en UTC.

No dan la ficha de cada persona, los miembros de una cohorte, las compras individuales ni los correos y capturas de los comentarios. Si algo se recorta, dice cuánto falta.

### Investigar una incidencia

Con `appId`, `issueId` y `occurrenceId?`, sin datos personales y con los hechos separados de las deducciones. [Qué responde cada una](issue-diagnostics.es.md#investiga-con-un-agente).

| Herramienta                                                           | Ruta, dentro de `/api/apps/:appId`                               |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `pulso_issue_diagnostic` (también `days?`, 1–90)                      | `GET /issues/:issueId/diagnostic`, 48 KiB como máximo            |
| `pulso_issue_occurrences` (`limit?`, 1–10, en vez de `occurrenceId?`) | `GET /issues/:issueId/occurrences`                               |
| `pulso_issue_timeline`, `pulso_issue_traces`                          | Una parte de `/diagnostic`                                       |
| `pulso_issue_release`                                                 | Una parte de `/diagnostic`, `GET /releases/:id` y `/deployments` |

`pulso_issue_fixes` (`appId`, `issueId`, `fixId?`) da los 5 [intentos de corrección](issue-fixes.es.md) más nuevos, de `GET /issues/:issueId/fixes`. `pulso_fix_verification` dice [si uno funcionó](issue-verification.es.md), de `/fixes/:fixId/verification`.

`pulso_list_services` (`appId`, `environment?`) da el estado de los [servicios de backend](service-monitors.es.md), de `GET /services`, y `pulso_monitor_details` (`appId`, `monitorId`), uno con sus resultados, de `GET /monitors/:id`. `pulso_monitor_history` (`appId`, `monitorId`, `days?`, `target?`), su [historial](service-history.es.md), de `GET /monitors/:id/history`. [Incidentes](service-incidents.es.md): `pulso_list_service_incidents` (`appId`, `state?`, `monitorId?`, `limit?`, `before?`), `pulso_service_incident` (`appId`, `incidentId`) y `pulso_list_maintenance` (`appId`).

Mejor que `pulso_issue_details` y `pulso_trace_details`, que dan el texto como lo envió la app. El [registro de actividad](audit-log.es.md) guarda cada llamada.

### Encuestas, experimentos y atribución

| Herramienta                 | Argumentos                                                                                                                                      | Ruta de la API del panel                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_surveys`        | `appId`                                                                                                                                         | `GET /api/apps/:appId/surveys`, con estado, preguntas, segmentación y recuentos de resultados                                     |
| `pulso_survey_results`      | `appId`, `surveyId`                                                                                                                             | `GET /api/apps/:appId/surveys/:surveyId/results`: tasa de finalización, valoraciones, NPS, opciones y últimas respuestas de texto |
| `pulso_survey_text_answers` | `appId`, `surveyId`, `questionId`, `cursor?`, `limit?` (1–100, por defecto 20)                                                                  | `GET /api/apps/:appId/surveys/:surveyId/answers/:questionId`, una página de respuestas de texto anteriores                        |
| `pulso_list_experiments`    | `appId`                                                                                                                                         | `GET /api/apps/:appId/experiments/saved`                                                                                          |
| `pulso_experiment_results`  | `appId`, `experimentId`, `days?`                                                                                                                | `GET /api/apps/:appId/experiments/saved/:experimentId/results`: variantes, guardarraíles, comprobación del reparto y veredicto    |
| `pulso_attribution`         | `appId`, `days?`, `model?`: `first_user` o `session`, `by?`: `source`, `medium`, `campaign`, `term` o `content`, `goal?`, `windowDays?` (1–365) | `GET /api/apps/:appId/attribution`                                                                                                |
| `pulso_campaign_conversion` | `appId`, `days?`, `model?`, `goal?`, `windowDays?`                                                                                              | `GET /api/apps/:appId/attribution/conversion`: usuarios, conversión e ingresos por campaña                                        |

Consulta [Encuestas](surveys.es.md), [Experimentos](experiments.es.md) y [Atribución de campañas](attribution.es.md) para el significado de cada campo.

### Comprobación del plan de seguimiento

`pulso_check_tracking_plan` valida antes el plan como `pulso_validate_tracking_plan` y con los límites del servidor (200 eventos de 50 propiedades y 256.000 bytes). La respuesta es la comparación del servidor tal cual: `summary`, una entrada por evento del plan con `status` `ok`, `drift` o `missing`, y los eventos `unexpected`.

## Herramientas de escritura

Se registran solo con `PULSO_API_TOKEN` y `PULSO_MCP_WRITES=1`. Todas exigen `confirm: true`:

| Herramienta                 | Argumentos                                            | Ruta de la API del panel                                                             |
| --------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pulso_create_draft_survey` | `appId`, `name`, `questions`, `targeting?`, `confirm` | `POST /api/apps/:appId/surveys`. Devuelve el borrador nuevo; inícialo desde el panel |
| `pulso_stop_survey`         | `appId`, `surveyId`, `confirm`                        | `POST /api/apps/:appId/surveys/:surveyId/stop`. 409 si la encuesta no está activa    |

`questions` y `targeting` siguen la [definición de encuesta](surveys.es.md#api): de 1 a 10 preguntas y una segmentación opcional. Por ejemplo:

```json
{
  "appId": "APP_ID",
  "name": "Checkout feedback",
  "questions": [{ "id": "nps", "type": "nps", "prompt": "How likely are you to recommend us?", "required": true }],
  "targeting": { "event": "checkout_completed", "sample": 50 },
  "confirm": true
}
```

Otras dos [vinculan una corrección a su incidencia](issue-fixes.es.md) con `PATCH /api/apps/:appId/issues/:issueId/fixes/:fixId`. Ninguna herramienta cambia el estado de una incidencia.

- `pulso_link_issue_fix`: `appId`, `issueId`, `fixId`, `affectedCommit?`, `repository?`, `pullRequestUrl?`, `fixCommit?`, `ci?`, `revision?`, `confirm`. 409 si sustituiría un valor sin `revision`.
- `pulso_declare_fix_release`: `appId`, `issueId`, `fixId`, `releaseIds?`, `deploymentIds?`, `confirm`. Solo añade.

## Recursos y sesión típica

Recursos: `pulso://docs/platforms`, `pulso://docs/integrations`, `pulso://docs/sdk`, `pulso://docs/protocol`, `pulso://docs/tracking-plan`, `pulso://docs/mcp` y `pulso://docs/mcp-tools`.

Una sesión típica de un agente: llama a `pulso_integration_guide`, escribe el plan y ejecuta `pulso_validate_tracking_plan`, añade a la app la salida de `pulso_generate_typed_events`, llama a `pulso_send_test_event` y confirma con `pulso_live_events` y `pulso_sdk_health`.
