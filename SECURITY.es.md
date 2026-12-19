# Política de seguridad

[English](SECURITY.md) · Español

## Reportar una vulnerabilidad

Reporta las vulnerabilidades en privado mediante el [reporte privado de vulnerabilidades de GitHub](https://github.com/Vdymir/pulso/security/advisories/new). No abras un issue, un pull request ni una discusión pública sobre una vulnerabilidad.

Incluye:

- El componente afectado: servidor, panel, un SDK, el servidor MCP o la CLI.
- La versión o el commit que probaste.
- Los pasos para reproducir el problema, o una prueba de concepto.
- El impacto: qué puede leer, cambiar o ejecutar un atacante.

El mantenedor responde en el aviso privado, comparte allí el avance y publica el aviso cuando hay una corrección. Quien reporta aparece en los créditos del aviso, salvo que pida lo contrario.

## Versiones con soporte

Pulso está en una fase temprana de desarrollo. Las correcciones de seguridad van al último commit de `main`. Los commits anteriores y los forks no reciben correcciones.

## Alcance

Ejemplos de problemas que conviene reportar:

- Acceso a `/api` o al panel sin una credencial válida: el token de administración, una sesión de miembro o un token de API (`pat_...`).
- Un miembro o token de API que llega a una app fuera de su lista, o que puede hacer más de lo que permiten su rol o sus alcances, como un miembro `viewer` o un token `read` que modifica datos, o cualquier token de API que gestiona miembros o tokens.
- Una forma de saltarse el límite de intentos de inicio de sesión, la caducidad de las sesiones o la de las invitaciones.
- Una clave pública (`pk_...`) que permite algo más que enviar datos y leer flags, o que llega a los datos de otra app.
- Un webhook de RevenueCat aceptado sin una cabecera de autorización o una firma válidas.
- Inyección a través de los datos de eventos, el feedback o los source maps, como inyección SQL o de scripts en el panel.
- Un SDK que envía datos después de que el usuario retire su consentimiento, o que envía el token de administración o un token de API.

Fuera de alcance:

- Claves públicas que aparecen dentro de las apps. Están pensadas para ser públicas.
- Problemas de configuración de una instalación concreta, como un `ADMIN_TOKEN` débil, un token de API con más alcances de los necesarios o un servidor expuesto sin TLS.
- Reportes de escáneres automáticos sin un impacto demostrado.

## Instalación segura

- Genera un `ADMIN_TOKEN` largo y aleatorio, por ejemplo con `openssl rand -hex 32`, y nunca lo incluyas en una app. Úsalo solo para configurar Pulso y como acceso de emergencia. Rótalo si se filtra: se cierran todas las sesiones del panel abiertas con él.
- Invita a tu equipo como miembros en **Acceso** con el rol más limitado y las menos apps que necesiten, en lugar de compartir `ADMIN_TOKEN`.
- Da al servidor MCP, a la CLI y a CI sus propios tokens de API solo con los alcances que necesitan, como `read` para el servidor MCP y `sourcemaps` para subir source maps, limitados a las apps que usan. Revoca los tokens que ya no uses. Nunca pongas un token de API en una app.
- Sirve Pulso por HTTPS y define `PUBLIC_URL=https://…`, o reenvía `X-Forwarded-Proto: https` desde tu proxy, para que las cookies de sesión se marquen como `Secure`.
- Activa la firma de los webhooks de RevenueCat y guarda el signing secret en Pulso.
- Rota la clave pública de una app en **Ajustes** si se usa de forma indebida.
- Mantén activada la limpieza en el servidor y elige plazos de conservación en la sección **Privacidad** de cada app. Define también un plazo para tus copias de seguridad: conservan los datos borrados después de hacerlas. Consulta [Privacidad y protección de datos](docs/privacy.es.md).
