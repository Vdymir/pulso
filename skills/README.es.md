# Skills de Pulso para agentes

[English](README.md) · Español

Esta carpeta contiene [Agent Skills](https://agentskills.io) que enseñan a los agentes de programación con IA a trabajar con Pulso.

| Skill                                             | Qué hace                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`pulso-integration`](pulso-integration/SKILL.md) | Integra el SDK de Pulso en una app: detecta la plataforma (web, Node.js, React Native, Expo, Swift, Android, Flutter, Kotlin Multiplatform), instala e inicializa el SDK, configura el consentimiento, las pantallas, la identidad, los eventos tipados, el reporte de errores y de crashes nativos, la vinculación con RevenueCat y el envío en segundo plano, y luego verifica los datos en el panel. |

Una skill es una carpeta con un archivo `SKILL.md` (frontmatter YAML e instrucciones), una
carpeta `references/` que el agente lee solo cuando la necesita y `scripts/` opcionales. El agente
carga la skill cuando tu petición coincide con su descripción, por ejemplo "añade la analítica de
Pulso a esta app" o "configura el reporte de crashes con Pulso".

## Requisitos

- Un servidor Pulso y una app creada en el panel, para tener la URL y la clave pública (`pk_…`).
- Una copia local de este repositorio, para instalar la skill. El SDK de JavaScript se instala
  desde npm y el de Swift desde la URL de este repositorio. Los de Kotlin, Flutter y Kotlin Multiplatform se integran desde el código
  fuente, y el agente los añade desde esa copia.
- Node.js 18 o posterior para `scripts/detect_platform.mjs` y el generador de eventos tipados.

Nunca pongas el token de administrador ni un token de API en la app. La skill solo escribe la clave pública en el código de la app.

## Instalar en Claude Code

Claude Code carga las skills personales desde `~/.claude/skills/` y las del proyecto desde
`<proyecto>/.claude/skills/`. Un enlace simbólico mantiene la skill al día cuando actualizas este repositorio.

```sh
# Personal, disponible en todos los proyectos
mkdir -p ~/.claude/skills
ln -s "$PULSO_REPO/skills/pulso-integration" ~/.claude/skills/pulso-integration

# O solo en una app, compartida con el equipo mediante el control de versiones
mkdir -p .claude/skills
cp -R "$PULSO_REPO/skills/pulso-integration" .claude/skills/
```

Abre una sesión nueva. Claude usa la skill automáticamente cuando la petición encaja, o puedes
invocarla con `/pulso-integration`.

## Instalar en Codex y otros agentes

Los agentes que leen carpetas de skills con el mismo formato (por ejemplo Codex) las buscan en
directorios como `~/.codex/skills/` o `~/.agents/skills/`. Consulta la documentación de tu agente
para conocer la ruta exacta.

```sh
mkdir -p ~/.codex/skills
ln -s "$PULSO_REPO/skills/pulso-integration" ~/.codex/skills/pulso-integration

# o bien
mkdir -p ~/.agents/skills
ln -s "$PULSO_REPO/skills/pulso-integration" ~/.agents/skills/pulso-integration
```

Si tu agente no admite skills, enlaza `skills/pulso-integration/SKILL.md` desde tu archivo
`AGENTS.md` y pídele que siga ese archivo.

## Subir a Claude.ai

Crea un zip cuya raíz contenga la carpeta `pulso-integration`.

```sh
cd "$PULSO_REPO/skills"
zip -r pulso-integration.zip pulso-integration
```

En Claude.ai abre **Settings → Capabilities**, comprueba que la ejecución de código está activada y
sube el zip en **Skills**. En Claude.ai la skill puede guiar los cambios y generar fragmentos de
código, pero no puede acceder a tu copia local de Pulso ni a los archivos de tu app salvo que los aportes.

## Uso con el servidor MCP de Pulso

Cuando las herramientas MCP de Pulso están disponibles (`pulso_send_test_event`,
`pulso_live_events`, `pulso_sdk_health` y otras), la skill indica al agente que las use para generar
eventos tipados y verificar la integración. Sin ellas recurre a curl y al panel. Consulta
[docs/mcp.es.md](../docs/mcp.es.md) para configurarlo.

## Actualizar o eliminar

Las instalaciones con enlace simbólico se actualizan con `git pull`. Las copias hay que volver a
copiarlas. Para eliminar la skill, borra su carpeta o su enlace del directorio de skills.
