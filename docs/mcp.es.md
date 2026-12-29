# Servidor MCP de Pulso

[English](mcp.md) · Español · [SDK por plataforma](platforms.es.md) · [Protocolo v1](../protocol/README.md)

`packages/mcp` es un servidor [Model Context Protocol](https://modelcontextprotocol.io) que permite a los agentes de programación con IA (Claude Code, Cursor, VS Code, Codex y otros clientes MCP) instrumentar apps con Pulso y leer sus métricas. Se ejecuta en local por stdio con Node.js 18 o posterior, o con Bun 1.5 o posterior.

Las opciones que se compararon, y por qué ganó esta, están en [Por qué Pulso tiene un servidor MCP](mcp-evaluation.es.md).

## Modelo de seguridad

- **Dos credenciales que nunca se mezclan.** La clave pública (`pk_…`) es la única credencial que contiene una app. `pulso_send_test_event` solo acepta valores que empiezan por `pk_`, así que no puede enviarse por ahí un secreto ni un token de API. El token de API (`pat_…`, `PULSO_API_TOKEN` aquí) lee datos del panel y nunca debe incluirse en una app.
- **Mínimo privilegio en el servidor.** Usa un token de API solo con el alcance `read`, limitado a las apps que necesita el agente. El servidor aplica ambas restricciones: las rutas de escritura responden 403 y las demás apps responden 404, envíe lo que envíe el cliente. Los tokens caducan (a los 90 días por defecto), muestran su último uso y se revocan en **Acceso**. `PULSO_ADMIN_TOKEN` (el `ADMIN_TOKEN` del servidor) sigue funcionando si `PULSO_API_TOKEN` no está definido, pero está obsoleto porque da acceso completo, así que `pulso-mcp` muestra un aviso en stderr.
- **Las herramientas de datos son opcionales y de solo lectura.** Solo se registran cuando hay un token definido y solo hacen peticiones `GET` a una lista fija de rutas, más los `POST` de `pulso_check_tracking_plan`, `pulso_funnel` y `pulso_paths`, que llevan la definición en el cuerpo, solo necesitan el alcance `read` y no guardan nada. No se expone la creación, rotación, modificación ni el borrado de apps, flags, incidencias, comentarios o usuarios.
- **Escribir requiere dos activaciones explícitas.** Las herramientas de escritura, `pulso_create_draft_survey`, `pulso_stop_survey`, `pulso_link_issue_fix` y `pulso_declare_fix_release`, solo se registran cuando `PULSO_MCP_WRITES=1` está definido junto con `PULSO_API_TOKEN`; nunca se ofrecen con el obsoleto `PULSO_ADMIN_TOKEN`. El token además necesita el alcance `write`, o el servidor responde 403. Cada llamada debe incluir `confirm: true`, que el agente solo indica cuando el usuario pidió ese cambio, y los clientes MCP piden permiso antes de ejecutar una herramienta que no es de solo lectura. Cada herramienta llega a una sola ruta: las encuestas siempre se crean como borrador, que ninguna app recibe, y para iniciar, editar o borrar una encuesta hay que usar el panel. Las dos últimas [vinculan una corrección a su incidencia](issue-fixes.es.md), y no pueden cambiar su estado, fusionar ni desplegar. El servidor guarda cada cambio en el registro de auditoría (`survey.create`, `survey.stop`, `issue.fix.report`).
- **El token no entra en la conversación.** Se lee del entorno del proceso, viaja solo en la cabecera `Authorization` y nunca aparece en los argumentos de las herramientas. Se elimina de la salida y de los mensajes de error. Se rechazan las redirecciones para que la cabecera no se reenvíe a otro host. `pulso_list_apps` omite la cabecera de autorización del webhook de RevenueCat.
- **Comprobaciones de transporte.** `PULSO_URL` debe usar HTTPS. HTTP sin cifrar solo se acepta para `localhost`, `127.0.0.1` y `[::1]`. Se rechazan las URL con credenciales incrustadas.
- **Exposición de datos.** Los eventos en vivo, las incidencias, los comentarios y las respuestas de texto de las encuestas pueden contener cualquier cosa que envíen tus apps y sus usuarios, incluido un texto que intente dar órdenes al agente. El servidor pide a los agentes que lo traten como datos, y las herramientas para [investigar una incidencia](issue-diagnostics.es.md#investiga-con-un-agente) además lo marcan como no fiable y quitan los datos personales que Pulso reconoce, pero deja el token en solo lectura y revisa lo que el agente quiera hacer con ello. Sigue las recomendaciones de privacidad del SDK (ID de usuario opacos, sin propiedades sensibles) y conecta un token solo a agentes a los que confiarías esos datos. Para experimentar, usa preferiblemente un servidor que no sea de producción.

## Configuración

| Variable            | Valor por defecto       | Uso                                                                                            |
| ------------------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| `PULSO_URL`         | `http://localhost:4318` | URL base del servidor de Pulso                                                                 |
| `PULSO_API_TOKEN`   | sin definir             | Token de API (`pat_…`) con el alcance `read`. Activa las herramientas de datos de solo lectura |
| `PULSO_ADMIN_TOKEN` | sin definir             | Alternativa obsoleta que solo se usa si `PULSO_API_TOKEN` no está definido                     |
| `PULSO_MCP_WRITES`  | sin definir             | `1` o `true` añade las herramientas de escritura. Requiere `PULSO_API_TOKEN` con `write`       |

Ejecútalo directamente para comprobar la configuración. Espera a un cliente MCP en stdin y termina con un mensaje en stderr si la configuración no es válida.

```sh
PULSO_URL=https://pulso.example.invalid npx -y @vdymirlabs/pulso-mcp@0.15.0
```

La versión 0.15.0 incluye el generador de eventos y los siete recursos de documentación. Asegúrate de que el cliente MCP encuentre `npx` en su PATH; las apps de escritorio pueden no heredar el de tu shell, así que usa la ruta absoluta de `npx` como comando si el servidor no arranca. Con Bun, cambia `npx -y` por `bunx` en los comandos y configuraciones siguientes.

Crea el token en el panel, en **Acceso**, solo con el alcance `read` y solo con las apps que necesita el agente. Un administrador también puede crearlo con la API. La respuesta muestra el `secret` una sola vez:

```sh
curl -X POST https://pulso.example.invalid/api/access/tokens \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"name":"MCP agent","scopes":["read"],"appIds":["APP_ID"],"expiresInDays":90}'
```

Para las herramientas de escritura, crea otro token con los alcances `read` y `write`, limitado a las mismas apps, y define `PULSO_MCP_WRITES=1` solo donde quieras que el agente cree borradores de encuestas, detenga encuestas y vincule correcciones a incidencias. El alcance `write` permite al token cambiar por la API todo lo que un editor puede cambiar en sus apps; el servidor MCP lo reduce a esas herramientas.

Si una herramienta de datos falla, HTTP 401 indica que el token es incorrecto, caducó o fue revocado; HTTP 403, que le falta el alcance `read` (o `write` en una herramienta de escritura; la comprobación del plan, los embudos y los recorridos son lecturas aunque usen `POST`); y HTTP 404, que la app o el ID no existen o que la app no está entre las del token. Los errores de validación y de conflicto (400, 409) incluyen el mensaje del servidor, como `Only an active survey can be stopped`, y HTTP 413 indica que el plan supera el límite de 256.000 bytes del cuerpo.

## Herramientas

El servidor tiene herramientas para integrar Pulso en una app y, con un token, también lee tus datos: apps, errores, versiones, rendimiento, uso, ingresos, comentarios, encuestas y experimentos. [Herramientas del servidor MCP](mcp-tools.es.md) las enumera con sus argumentos y rutas.

## Configuración de clientes

Omite `PULSO_API_TOKEN` para exponer solo las herramientas de integración. Para añadir las herramientas de escritura, agrega `PULSO_MCP_WRITES=1` al mismo bloque `env`, por ejemplo `--env PULSO_MCP_WRITES=1` en Claude Code, y usa un token con el alcance `write`.

### Claude Code

```sh
claude mcp add pulso \
  --env PULSO_URL=https://pulso.example.invalid \
  --env PULSO_API_TOKEN="$PULSO_API_TOKEN" \
  -- npx -y @vdymirlabs/pulso-mcp@0.15.0
```

El ámbito por defecto es local al proyecto actual. En un `.mcp.json` compartido, referencia el token como `${PULSO_API_TOKEN}` en lugar de guardarlo en el repositorio:

```json
{
  "mcpServers": {
    "pulso": {
      "command": "npx",
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.15.0"],
      "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "${PULSO_API_TOKEN}" }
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
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.15.0"],
      "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "${env:PULSO_API_TOKEN}" }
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
      "args": ["-y", "@vdymirlabs/pulso-mcp@0.15.0"],
      "env": { "PULSO_URL": "https://pulso.example.invalid", "PULSO_API_TOKEN": "${input:pulso-api-token}" }
    }
  }
}
```

### Codex

Añade a `~/.codex/config.toml`:

```toml
[mcp_servers.pulso]
command = "npx"
args = ["-y", "@vdymirlabs/pulso-mcp@0.15.0"]
env = { PULSO_URL = "https://pulso.example.invalid" }
env_vars = ["PULSO_API_TOKEN"]
```

`env_vars` reenvía `PULSO_API_TOKEN` desde tu shell, así el token no queda en el archivo. También puedes ejecutar `codex mcp add pulso --env PULSO_URL=https://pulso.example.invalid -- npx -y @vdymirlabs/pulso-mcp@0.15.0`.

## Desarrollo

```sh
bun run --filter @vdymirlabs/pulso-mcp typecheck
bun run --filter @vdymirlabs/pulso-mcp test
```

Las pruebas conectan un cliente mediante el transporte en memoria del SDK e inyectan `fetch`, así que no hacen peticiones de red. Cuando cambie una API de un SDK, actualiza `packages/mcp/src/guides.ts` junto con la documentación de plataformas.
