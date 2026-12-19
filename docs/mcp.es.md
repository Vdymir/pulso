# Servidor MCP de Pulso

[English](mcp.md) · Español · [SDK por plataforma](platforms.md) · [Protocolo v1](../protocol/README.md)

`packages/mcp` es un servidor [Model Context Protocol](https://modelcontextprotocol.io) que permite a los agentes de programación con IA (Claude Code, Cursor, VS Code, Codex y otros clientes MCP) instrumentar apps con Pulso y leer sus métricas. Se ejecuta en local por stdio con Bun 1.5 o posterior.

## Evaluación

### Por qué MCP merece la pena en Pulso

Los agentes que integran un SDK de analítica fallan de forma predecible: deducen nombres de API de otros productos, inventan nombres de eventos que divergen entre plataformas, nunca comprueban que los eventos llegan al servidor y no pueden ver si una versión empeoró las cosas. Pulso admite siete clientes con APIs distintas de inicialización, consentimiento y fallos, así que una respuesta genérica suele estar mal en al menos uno de ellos.

Un servidor MCP lo resuelve con herramientas que los agentes descubren automáticamente y llaman con argumentos validados:

- **Código de integración preciso.** Las guías se mantienen junto a los SDK y cubren instalación, inicialización, seguimiento, consentimiento, recogida de fallos y ciclo de vida en cada plataforma.
- **Una única fuente de verdad para los nombres de eventos.** La validación y la generación de código reutilizan `protocol/events.mjs`, así que lo que produce el agente coincide con lo que comprueba la CI.
- **Un ciclo de verificación cerrado.** El agente envía un evento de prueba real con la clave pública y, con un token de administrador, lo confirma en Live y en SDK Health.
- **Preguntas sobre producción con datos reales.** Las herramientas de solo lectura responden a preguntas como «¿qué incidencias volvieron a aparecer en los últimos 7 días?» con datos reales en lugar de suposiciones.

### Alternativas consideradas

| Opción                         | Ventajas                                                                                                                                                                                                               | Límites para Pulso                                                                                                                                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Solo una skill o instrucciones | No hay proceso que ejecutar. Útil para flujos de trabajo y convenciones.                                                                                                                                               | Texto estático. No puede validar un plan, generar código de forma determinista, enviar un evento de prueba ni leer datos en vivo. El contenido puede quedar desfasado en cada cliente.                                                   |
| Solo un documento OpenAPI      | `protocol/openapi.yaml` ya describe la API del SDK.                                                                                                                                                                    | Cubre el protocolo de red, no el uso de los SDK. Los agentes llamarían a HTTP directamente sin salvaguardas, y la API de administración requeriría el token en el contexto del agente con endpoints de escritura y borrado a su alcance. |
| CLI (`packages/cli`)           | Funciona en cualquier terminal y en CI. Ya configura proyectos y sube mapas de código.                                                                                                                                 | Los agentes tienen que saber que existe e interpretar una salida pensada para personas. Sin descubrimiento, entradas tipadas ni recursos navegables.                                                                                     |
| **Servidor MCP**               | Herramientas tipadas y descubribles, resultados estructurados, documentación como recursos y una sola configuración para todos los clientes MCP. El acceso de administración se reduce a una lista cerrada de lectura. | Un proceso local más que configurar.                                                                                                                                                                                                     |

### Decisión

Construir el servidor MCP y mantener el resto como complementos. El servidor MCP es la interfaz para agentes en integración y verificación. Las skills describen cuándo y por qué llamar a sus herramientas. La CLI sigue siendo la herramienta para personas y CI en la configuración y la subida de mapas de código. OpenAPI sigue siendo el contrato del protocolo. El servidor reutiliza código del repositorio (`protocol/events.mjs` y la documentación) en lugar de duplicarlo y solo llama a rutas HTTP existentes, así que no requiere cambios en el servidor.

## Modelo de seguridad

- **Dos credenciales que nunca se mezclan.** La clave pública (`pk_…`) es la única credencial que contiene una app. `pulso_send_test_event` solo acepta valores que empiezan por `pk_`, así que no puede enviarse por ahí un secreto ni el token de administrador. El token de administrador (`ADMIN_TOKEN` en el servidor, `PULSO_ADMIN_TOKEN` aquí) da acceso completo al panel y nunca debe incluirse en una app.
- **Las herramientas de administración son opcionales y de solo lectura.** Solo se registran cuando `PULSO_ADMIN_TOKEN` está definido y solo hacen peticiones `GET` a una lista fija de rutas. No se expone la creación, rotación, modificación ni el borrado de apps, flags, incidencias, comentarios o usuarios.
- **El token no entra en la conversación.** Se lee del entorno del proceso, viaja solo en la cabecera `Authorization` y nunca aparece en los argumentos de las herramientas. Se elimina de la salida y de los mensajes de error. Se rechazan las redirecciones para que la cabecera no se reenvíe a otro host. `pulso_list_apps` omite la cabecera de autorización del webhook de RevenueCat.
- **Comprobaciones de transporte.** `PULSO_URL` debe usar HTTPS. HTTP sin cifrar solo se acepta para `localhost`, `127.0.0.1` y `[::1]`. Se rechazan las URL con credenciales incrustadas.
- **Exposición de datos.** Los eventos en vivo y las incidencias pueden contener cualquier propiedad que envíen tus apps. Sigue las recomendaciones de privacidad del SDK (ID de usuario opacos, sin propiedades sensibles) y conecta el token de administrador solo a agentes a los que confiarías esos datos. Para experimentar, usa preferiblemente un servidor que no sea de producción.

## Configuración

| Variable            | Valor por defecto       | Uso                                                       |
| ------------------- | ----------------------- | --------------------------------------------------------- |
| `PULSO_URL`         | `http://localhost:4318` | URL base del servidor de Pulso                            |
| `PULSO_ADMIN_TOKEN` | sin definir             | Activa las herramientas de administración de solo lectura |

Ejecútalo directamente para comprobar la configuración. Espera a un cliente MCP en stdin y termina con un mensaje en stderr si la configuración no es válida.

```sh
bun install --frozen-lockfile
PULSO_URL=https://pulso.example.com bun packages/mcp/src/index.ts
```

El servidor lee `protocol/events.mjs` y la documentación del repositorio, así que ejecútalo desde una copia de este repositorio.

## Referencia de herramientas

| Herramienta                    | Argumentos                                                                            | Resultado                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `pulso_integration_guide`      | `platform`: `web`, `react-native`, `expo`, `swift`, `android`, `flutter` o `kmp`      | Markdown con los pasos de instalación, inicialización, seguimiento, consentimiento, errores y fallos, y envío y ciclo de vida, con código |
| `pulso_validate_tracking_plan` | `plan`: cadena JSON u objeto con el formato de [events.json](../protocol/events.json) | `{ valid, events }` o `{ valid: false, errors }` con cada evento no válido                                                                |
| `pulso_generate_typed_events`  | `plan`, `language`: `typescript`, `swift`, `kotlin`, `kmp` o `dart`                   | Nombre de archivo y ejemplo de uso, y después el código exacto que escribe `bun protocol/events.mjs`                                      |
| `pulso_send_test_event`        | `publicKey` (`pk_…`), `name` (por defecto `pulso_test`)                               | `{ accepted, status, counts, event }`. Envía un evento `track` del protocolo v1 a `POST /v1/ingest` como SDK `pulso-mcp`                  |

Herramientas de administración, registradas solo con `PULSO_ADMIN_TOKEN`:

| Herramienta          | Argumentos                                                               | Ruta de administración                              |
| -------------------- | ------------------------------------------------------------------------ | --------------------------------------------------- |
| `pulso_list_apps`    | ninguno                                                                  | `GET /api/apps` sin secretos de webhook             |
| `pulso_app_overview` | `appId`, `days?` (1–365, por defecto 30)                                 | `GET /api/apps/:appId/overview`                     |
| `pulso_live_events`  | `appId`                                                                  | `GET /api/apps/:appId/live`, los últimos 50 eventos |
| `pulso_list_issues`  | `appId`, `days?`, `status?`: `open`, `regressed`, `resolved` o `ignored` | `GET /api/apps/:appId/issues`                       |
| `pulso_sdk_health`   | `appId`                                                                  | `GET /api/apps/:appId/sdk-health`                   |
| `pulso_list_flags`   | `appId`                                                                  | `GET /api/apps/:appId/flags`                        |

Recursos: `pulso://docs/platforms`, `pulso://docs/integrations`, `pulso://docs/sdk`, `pulso://docs/protocol`, `pulso://docs/tracking-plan` y `pulso://docs/mcp`.

Una sesión típica de un agente: llama a `pulso_integration_guide`, escribe el plan y ejecuta `pulso_validate_tracking_plan`, añade a la app la salida de `pulso_generate_typed_events`, llama a `pulso_send_test_event` y confirma con `pulso_live_events` y `pulso_sdk_health`.

## Configuración de clientes

Sustituye `/path/to/pulso` por la ruta absoluta de tu copia. Omite `PULSO_ADMIN_TOKEN` para exponer solo las herramientas de integración.

### Claude Code

```sh
claude mcp add pulso \
  --env PULSO_URL=https://pulso.example.com \
  --env PULSO_ADMIN_TOKEN="$PULSO_ADMIN_TOKEN" \
  -- bun /path/to/pulso/packages/mcp/src/index.ts
```

El ámbito por defecto es local al proyecto actual. En un `.mcp.json` compartido, referencia el token como `${PULSO_ADMIN_TOKEN}` en lugar de guardarlo en el repositorio:

```json
{
  "mcpServers": {
    "pulso": {
      "command": "bun",
      "args": ["/path/to/pulso/packages/mcp/src/index.ts"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_ADMIN_TOKEN": "${PULSO_ADMIN_TOKEN}" }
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
      "command": "bun",
      "args": ["/path/to/pulso/packages/mcp/src/index.ts"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_ADMIN_TOKEN": "${env:PULSO_ADMIN_TOKEN}" }
    }
  }
}
```

### VS Code

Añade a `.vscode/mcp.json`. VS Code pide el token una vez y lo guarda de forma segura:

```json
{
  "inputs": [{ "type": "promptString", "id": "pulso-admin-token", "description": "Pulso admin token", "password": true }],
  "servers": {
    "pulso": {
      "type": "stdio",
      "command": "bun",
      "args": ["/path/to/pulso/packages/mcp/src/index.ts"],
      "env": { "PULSO_URL": "https://pulso.example.com", "PULSO_ADMIN_TOKEN": "${input:pulso-admin-token}" }
    }
  }
}
```

### Codex

Añade a `~/.codex/config.toml`:

```toml
[mcp_servers.pulso]
command = "bun"
args = ["/path/to/pulso/packages/mcp/src/index.ts"]
env = { PULSO_URL = "https://pulso.example.com" }
env_vars = ["PULSO_ADMIN_TOKEN"]
```

`env_vars` reenvía `PULSO_ADMIN_TOKEN` desde tu shell, así el token no queda en el archivo. También puedes ejecutar `codex mcp add pulso --env PULSO_URL=https://pulso.example.com -- bun /path/to/pulso/packages/mcp/src/index.ts`.

## Desarrollo

```sh
bun run --filter @pulso/mcp typecheck
bun run --filter @pulso/mcp test
```

Las pruebas conectan un cliente mediante el transporte en memoria del SDK e inyectan `fetch`, así que no hacen peticiones de red. Cuando cambie una API de un SDK, actualiza `packages/mcp/src/guides.ts` junto con la documentación de plataformas.
