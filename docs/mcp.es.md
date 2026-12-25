# Servidor MCP de Pulso

[English](mcp.md) · Español · [SDK por plataforma](platforms.md) · [Protocolo v1](../protocol/README.md)

`packages/mcp` es un servidor [Model Context Protocol](https://modelcontextprotocol.io) que permite a los agentes de programación con IA (Claude Code, Cursor, VS Code, Codex y otros clientes MCP) instrumentar apps con Pulso y leer sus métricas. Se ejecuta en local por stdio con Node.js 18 o posterior, o con Bun 1.5 o posterior.

## Evaluación

### Por qué MCP merece la pena en Pulso

Los agentes que integran un SDK de analítica fallan de forma predecible: deducen nombres de API de otros productos, inventan nombres de eventos que divergen entre plataformas, nunca comprueban que los eventos llegan al servidor y no pueden ver si una versión empeoró las cosas. Pulso admite siete clientes con APIs distintas de inicialización, consentimiento y fallos, así que una respuesta genérica suele estar mal en al menos uno de ellos.

Un servidor MCP lo resuelve con herramientas que los agentes descubren automáticamente y llaman con argumentos validados:

- **Código de integración preciso.** Las guías se mantienen junto a los SDK y cubren instalación, inicialización, seguimiento, consentimiento, recogida de fallos y ciclo de vida en cada plataforma.
- **Una única fuente de verdad para los nombres de eventos.** La validación y la generación de código reutilizan `protocol/generate-events.mjs`, así que lo que produce el agente coincide con lo que comprueba la CI.
- **Un ciclo de verificación cerrado.** El agente envía un evento de prueba real con la clave pública y, con un token de API de solo lectura, lo confirma en Live y en SDK Health.
- **Preguntas sobre producción con datos reales.** Las herramientas de solo lectura responden a preguntas como «¿qué incidencias volvieron a aparecer en los últimos 7 días?», «¿cuál es el NPS de la encuesta de checkout?» o «¿qué campaña convierte mejor?» con datos reales en lugar de suposiciones.

### Alternativas consideradas

| Opción                         | Ventajas                                                                                                                                                                                                                                                                            | Límites para Pulso                                                                                                                                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Solo una skill o instrucciones | No hay proceso que ejecutar. Útil para flujos de trabajo y convenciones.                                                                                                                                                                                                            | Texto estático. No puede validar un plan, generar código de forma determinista, enviar un evento de prueba ni leer datos en vivo. El contenido puede quedar desfasado en cada cliente.                                                   |
| Solo un documento OpenAPI      | `protocol/openapi.yaml` ya describe la API del SDK.                                                                                                                                                                                                                                 | Cubre el protocolo de red, no el uso de los SDK. Los agentes llamarían a HTTP directamente sin salvaguardas, y la API de administración requeriría el token en el contexto del agente con endpoints de escritura y borrado a su alcance. |
| CLI (`packages/cli`)           | Funciona en cualquier terminal y en CI. Ya configura proyectos y sube mapas de código.                                                                                                                                                                                              | Los agentes tienen que saber que existe e interpretar una salida pensada para personas. Sin descubrimiento, entradas tipadas ni recursos navegables.                                                                                     |
| **Servidor MCP**               | Herramientas tipadas y descubribles, resultados estructurados, documentación como recursos y una sola configuración para todos los clientes MCP. El acceso de administración se reduce a una lista cerrada, de solo lectura salvo que se activen las escrituras de forma explícita. | Un proceso local más que configurar.                                                                                                                                                                                                     |

### Decisión

Construir el servidor MCP y mantener el resto como complementos. El servidor MCP es la interfaz para agentes en integración y verificación. Las skills describen cuándo y por qué llamar a sus herramientas. La CLI sigue siendo la herramienta para personas y CI en la configuración y la subida de mapas de código. OpenAPI sigue siendo el contrato del protocolo. El servidor reutiliza código del repositorio (`protocol/generate-events.mjs` y la documentación) en lugar de duplicarlo y solo llama a rutas HTTP existentes, así que no requiere cambios en el servidor.

## Modelo de seguridad

- **Dos credenciales que nunca se mezclan.** La clave pública (`pk_…`) es la única credencial que contiene una app. `pulso_send_test_event` solo acepta valores que empiezan por `pk_`, así que no puede enviarse por ahí un secreto ni un token de API. El token de API (`pat_…`, `PULSO_API_TOKEN` aquí) lee datos del panel y nunca debe incluirse en una app.
- **Mínimo privilegio en el servidor.** Usa un token de API solo con el alcance `read`, limitado a las apps que necesita el agente. El servidor aplica ambas restricciones: las rutas de escritura responden 403 y las demás apps responden 404, envíe lo que envíe el cliente. Los tokens caducan (a los 90 días por defecto), muestran su último uso y se revocan en **Acceso**. `PULSO_ADMIN_TOKEN` (el `ADMIN_TOKEN` del servidor) sigue funcionando si `PULSO_API_TOKEN` no está definido, pero está obsoleto porque da acceso completo, así que `pulso-mcp` muestra un aviso en stderr.
- **Las herramientas de datos son opcionales y de solo lectura.** Solo se registran cuando hay un token definido y solo hacen peticiones `GET` a una lista fija de rutas, más un `POST` que solo lee: `pulso_check_tracking_plan` envía el plan en el cuerpo de `POST /api/apps/:appId/plan-check`, que necesita el alcance `read` y no guarda nada. No se expone la creación, rotación, modificación ni el borrado de apps, flags, incidencias, comentarios o usuarios.
- **Escribir requiere dos activaciones explícitas.** Las dos herramientas de escritura, `pulso_create_draft_survey` y `pulso_stop_survey`, solo se registran cuando `PULSO_MCP_WRITES=1` está definido junto con `PULSO_API_TOKEN`; nunca se ofrecen con el obsoleto `PULSO_ADMIN_TOKEN`. El token además necesita el alcance `write`, o el servidor responde 403. Cada llamada debe incluir `confirm: true`, que el agente solo indica cuando el usuario pidió ese cambio, y los clientes MCP piden permiso antes de ejecutar una herramienta que no es de solo lectura. Cada herramienta llega a una sola ruta: las encuestas siempre se crean como borrador, que ninguna app recibe, y para iniciar, editar o borrar una encuesta hay que usar el panel. El servidor registra ambos cambios en el registro de auditoría (`survey.create`, `survey.stop`).
- **El token no entra en la conversación.** Se lee del entorno del proceso, viaja solo en la cabecera `Authorization` y nunca aparece en los argumentos de las herramientas. Se elimina de la salida y de los mensajes de error. Se rechazan las redirecciones para que la cabecera no se reenvíe a otro host. `pulso_list_apps` omite la cabecera de autorización del webhook de RevenueCat.
- **Comprobaciones de transporte.** `PULSO_URL` debe usar HTTPS. HTTP sin cifrar solo se acepta para `localhost`, `127.0.0.1` y `[::1]`. Se rechazan las URL con credenciales incrustadas.
- **Exposición de datos.** Los eventos en vivo, las incidencias y las respuestas de texto de las encuestas pueden contener cualquier cosa que envíen tus apps y sus usuarios. Sigue las recomendaciones de privacidad del SDK (ID de usuario opacos, sin propiedades sensibles) y conecta un token solo a agentes a los que confiarías esos datos. Para experimentar, usa preferiblemente un servidor que no sea de producción.

## Configuración

| Variable            | Valor por defecto       | Uso                                                                                            |
| ------------------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| `PULSO_URL`         | `http://localhost:4318` | URL base del servidor de Pulso                                                                 |
| `PULSO_API_TOKEN`   | sin definir             | Token de API (`pat_…`) con el alcance `read`. Activa las herramientas de datos de solo lectura |
| `PULSO_ADMIN_TOKEN` | sin definir             | Alternativa obsoleta que solo se usa si `PULSO_API_TOKEN` no está definido                     |
| `PULSO_MCP_WRITES`  | sin definir             | `1` o `true` añade las herramientas de escritura. Requiere `PULSO_API_TOKEN` con `write`       |

Ejecútalo directamente para comprobar la configuración. Espera a un cliente MCP en stdin y termina con un mensaje en stderr si la configuración no es válida.

```sh
PULSO_URL=https://pulso.example.com npx -y @vdymirlabs/pulso-mcp@0.9.1
```

La versión 0.9.1 incluye el generador de eventos y los seis recursos de documentación. Asegúrate de que el cliente MCP encuentre `npx` en su PATH; las apps de escritorio pueden no heredar el de tu shell, así que usa la ruta absoluta de `npx` como comando si el servidor no arranca. Con Bun, cambia `npx -y` por `bunx` en los comandos y configuraciones siguientes.

Crea el token en el panel, en **Acceso**, solo con el alcance `read` y solo con las apps que necesita el agente. Un administrador también puede crearlo con la API. La respuesta muestra el `secret` una sola vez:

```sh
curl -X POST https://pulso.example.com/api/access/tokens \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"name":"MCP agent","scopes":["read"],"appIds":["APP_ID"],"expiresInDays":90}'
```

Para las herramientas de escritura, crea otro token con los alcances `read` y `write`, limitado a las mismas apps, y define `PULSO_MCP_WRITES=1` solo donde quieras que el agente cree borradores de encuestas y detenga encuestas. El alcance `write` permite al token cambiar por la API todo lo que un editor puede cambiar en sus apps; el servidor MCP lo reduce a esas dos herramientas.

Si una herramienta de datos falla, HTTP 401 indica que el token es incorrecto, caducó o fue revocado; HTTP 403, que le falta el alcance `read` (o `write` en una herramienta de escritura; `pulso_check_tracking_plan` es una lectura aunque use `POST`); y HTTP 404, que la app o el ID no existen o que la app no está entre las del token. Los errores de validación y de conflicto (400, 409) incluyen el mensaje del servidor, como `Only an active survey can be stopped`, y HTTP 413 indica que el plan supera el límite de 256.000 bytes del cuerpo.

## Referencia de herramientas

| Herramienta                    | Argumentos                                                                            | Resultado                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_integration_guide`      | `platform`: `web`, `react-native`, `expo`, `swift`, `android`, `flutter` o `kmp`      | Markdown con los pasos de instalación, inicialización, seguimiento, consentimiento, errores y fallos, y envío y ciclo de vida, con código |
| `pulso_validate_tracking_plan` | `plan`: cadena JSON u objeto con el formato de [events.json](../protocol/events.json) | `{ valid, events, warnings? }` o `{ valid: false, errors, warnings? }` con cada evento no válido                                          |
| `pulso_generate_typed_events`  | `plan`, `language`: `typescript`, `swift`, `kotlin`, `kmp` o `dart`                   | Nombre de archivo y ejemplo de uso, y después el código exacto que escribe `bun protocol/generate-events.mjs`                             |
| `pulso_send_test_event`        | `publicKey` (`pk_…`), `name` (por defecto `pulso_test`)                               | `{ accepted, status, counts, event }`. Envía un evento `track` del protocolo v1 a `POST /v1/ingest` como SDK `pulso-mcp`                  |

Las dos herramientas de planes añaden `warnings` no bloqueantes, solo cuando hay alguno, para eventos reservados (`campaign_open` y los eventos de autocapture), propiedades que la ingesta descarta en ellos y tipos incompatibles, con el mismo texto que `bun protocol/events.mjs`. `pulso_generate_typed_events` los devuelve como un tercer bloque de texto después del código.

Herramientas de datos, registradas solo con un token:

| Herramienta                 | Argumentos                                                                                                         | Ruta de la API del panel                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_list_apps`           | ninguno                                                                                                            | `GET /api/apps`, solo las apps del token, sin secretos de webhook                                                                      |
| `pulso_app_overview`        | `appId`, `days?` (1–365, por defecto 30)                                                                           | `GET /api/apps/:appId/overview`                                                                                                        |
| `pulso_live_events`         | `appId`                                                                                                            | `GET /api/apps/:appId/live`, los últimos 50 eventos                                                                                    |
| `pulso_list_issues`         | `appId`, `days?`, `status?`: `open`, `regressed`, `resolved` o `ignored`                                           | `GET /api/apps/:appId/issues`                                                                                                          |
| `pulso_sdk_health`          | `appId`                                                                                                            | `GET /api/apps/:appId/sdk-health`                                                                                                      |
| `pulso_list_flags`          | `appId`                                                                                                            | `GET /api/apps/:appId/flags`                                                                                                           |
| `pulso_check_tracking_plan` | `appId`, `plan` (cadena JSON u objeto, de 1 a 200 eventos de hasta 50 propiedades), `days?` (1–90, por defecto 30) | `POST /api/apps/:appId/plan-check` con `{ plan, days? }`: eventos ausentes, desvíos de propiedades y eventos inesperados. Solo lectura |

Encuestas, experimentos y atribución, también de solo lectura y registradas con un token:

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

`pulso_check_tracking_plan` valida el plan con las mismas reglas que `pulso_validate_tracking_plan` y con los límites de tamaño del servidor (como mucho 200 eventos de 50 propiedades cada uno, en un cuerpo de como mucho 256.000 bytes) antes de enviar nada, así que un plan no válido nunca llega al servidor. La respuesta es la comparación del servidor tal cual: `summary`, una entrada por evento del plan con `status` `ok`, `drift` o `missing`, y los eventos `unexpected` fuera del plan. Necesita un servidor de Pulso con la ruta de comprobación del plan; uno anterior responde 404.

Herramientas de escritura, registradas solo con `PULSO_API_TOKEN` y `PULSO_MCP_WRITES=1`. Ambas exigen `confirm: true`:

| Herramienta                 | Argumentos                                            | Ruta de la API del panel                                                             |
| --------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pulso_create_draft_survey` | `appId`, `name`, `questions`, `targeting?`, `confirm` | `POST /api/apps/:appId/surveys`. Devuelve el borrador nuevo; inícialo desde el panel |
| `pulso_stop_survey`         | `appId`, `surveyId`, `confirm`                        | `POST /api/apps/:appId/surveys/:surveyId/stop`. 409 si la encuesta no está activa    |

`questions` y `targeting` siguen la [definición de encuesta](surveys.es.md#api): de 1 a 10 preguntas de tipo `rating`, `nps`, `single`, `multiple` o `text` con ID únicos, y `event`, `platforms`, `minAppVersion` y `sample` opcionales. Por ejemplo:

```json
{
  "appId": "APP_ID",
  "name": "Checkout feedback",
  "questions": [
    { "id": "nps", "type": "nps", "prompt": "How likely are you to recommend us?", "required": true },
    { "id": "why", "type": "text", "prompt": "Anything else?" }
  ],
  "targeting": { "event": "checkout_completed", "sample": 50 },
  "confirm": true
}
```

Recursos: `pulso://docs/platforms`, `pulso://docs/integrations`, `pulso://docs/sdk`, `pulso://docs/protocol`, `pulso://docs/tracking-plan` y `pulso://docs/mcp`.

Una sesión típica de un agente: llama a `pulso_integration_guide`, escribe el plan y ejecuta `pulso_validate_tracking_plan`, añade a la app la salida de `pulso_generate_typed_events`, llama a `pulso_send_test_event` y confirma con `pulso_live_events` y `pulso_sdk_health`.

## Configuración de clientes

Omite `PULSO_API_TOKEN` para exponer solo las herramientas de integración. Para añadir las herramientas de escritura, agrega `PULSO_MCP_WRITES=1` al mismo bloque `env`, por ejemplo `--env PULSO_MCP_WRITES=1` en Claude Code, y usa un token con el alcance `write`.

### Claude Code

```sh
claude mcp add pulso \
  --env PULSO_URL=https://pulso.example.com \
  --env PULSO_API_TOKEN="$PULSO_API_TOKEN" \
  -- npx -y @vdymirlabs/pulso-mcp@0.9.1
```

El ámbito por defecto es local al proyecto actual. En un `.mcp.json` compartido, referencia el token como `${PULSO_API_TOKEN}` en lugar de guardarlo en el repositorio:

```json
{
  "mcpServers": {
    "pulso": {
      "command": "npx",
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.9.1"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_API_TOKEN": "${PULSO_API_TOKEN}" }
    }
  }
}
```

### Cursor

Añade a `.cursor/mcp.json` en el proyecto o a `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pulso": {
      "command": "npx",
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.9.1"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_API_TOKEN": "${env:PULSO_API_TOKEN}" }
    }
  }
}
```

### VS Code

Añade a `.vscode/mcp.json`. VS Code pide el token una vez y lo guarda de forma segura:

```json
{
  "inputs": [
    { "type": "promptString", "id": "pulso-api-token", "description": "Pulso API token (read scope)", "password": true }
  ],
  "servers": {
    "pulso": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.9.1"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_API_TOKEN": "${input:pulso-api-token}" }
    }
  }
}
```

### Codex

Añade a `~/.codex/config.toml`:

```toml
[mcp_servers.pulso]
command = "npx"
args = ["-y", "@vdymirlabs/pulso-mcp@0.9.1"]
env = { PULSO_URL = "https://pulso.example.com" }
env_vars = ["PULSO_API_TOKEN"]
```

`env_vars` reenvía `PULSO_API_TOKEN` desde tu shell, así el token no queda en el archivo. También puedes ejecutar `codex mcp add pulso --env PULSO_URL=https://pulso.example.com -- npx -y @vdymirlabs/pulso-mcp@0.9.1`.

## Desarrollo

```sh
bun run --filter @vdymirlabs/pulso-mcp typecheck
bun run --filter @vdymirlabs/pulso-mcp test
```

Las pruebas conectan un cliente mediante el transporte en memoria del SDK e inyectan `fetch`, así que no hacen peticiones de red. Cuando cambie una API de un SDK, actualiza `packages/mcp/src/guides.ts` junto con la documentación de plataformas.
