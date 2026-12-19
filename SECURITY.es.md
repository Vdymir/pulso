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

- Acceso a `/api` o al panel sin un token de administración válido.
- Una clave pública (`pk_...`) que permite algo más que enviar datos y leer flags, o que llega a los datos de otra app.
- Un webhook de RevenueCat aceptado sin una cabecera de autorización o una firma válidas.
- Inyección a través de los datos de eventos, el feedback o los source maps, como inyección SQL o de scripts en el panel.
- Un SDK que envía datos después de que el usuario retire su consentimiento, o que envía el token de administración.

Fuera de alcance:

- Claves públicas que aparecen dentro de las apps. Están pensadas para ser públicas.
- Problemas de configuración de una instalación concreta, como un `ADMIN_TOKEN` débil o un servidor expuesto sin TLS.
- Reportes de escáneres automáticos sin un impacto demostrado.

## Instalación segura

- Genera un `ADMIN_TOKEN` largo y aleatorio, por ejemplo con `openssl rand -hex 32`, y nunca lo incluyas en una app.
- Sirve Pulso por HTTPS.
- Activa la firma de los webhooks de RevenueCat y guarda el signing secret en Pulso.
- Rota la clave pública de una app en **Ajustes** si se usa de forma indebida.
