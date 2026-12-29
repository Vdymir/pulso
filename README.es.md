![Pulso — Analítica de uso, errores e ingresos de tus apps en tu propio servidor](docs/brand/github-social-preview.png)

# Pulso

[English](README.md) · Español

**Pulso es una alternativa gratis y de código abierto** a Google Analytics, Sentry, PostHog, Expo Observe y EAS Update. Con la [licencia MIT](LICENSE) solo pagas tu infraestructura.

Mide uso e ingresos, investiga errores, prueba funciones y publica [actualizaciones OTA firmadas para Expo](docs/ota.es.md) desde tu servidor.

[SDK por plataforma y eventos tipados](docs/platforms.es.md) · [Ejemplos](examples/README.md) · [Protocolo v1](protocol/README.md) · [Módulos](docs/modules.es.md) · [Simbolización nativa](docs/symbolication.es.md) · [ANR y bloqueos](docs/native-diagnostics.es.md) · [Cohortes](docs/cohorts.es.md) · [Experimentos](docs/experiments.es.md) · [Encuestas](docs/surveys.es.md) · [Ingresos y LTV](docs/revenue.es.md) · [Comprobación del plan de tracking](docs/tracking-plan.es.md) · [Diagnóstico de incidencias](docs/issue-diagnostics.es.md) · [Código de una incidencia](docs/issue-checkout.es.md) · [Reproducir una incidencia](docs/issue-reproduction.es.md) · [Monitores de servicios](docs/service-monitors.es.md) · [Sondas externas](docs/external-probes.es.md) · [Prueba de regresión](docs/issue-regression.es.md) · [¿Funcionó?](docs/issue-verification.es.md)

![Portafolio de Pulso que compara ingresos netos, MRR, usuarios activos y sesiones sin crash de tres apps de demostración](docs/screenshots/01-portfolio.png)

```
packages/sdk      SDK sin dependencias (web, React Native/Expo, Node) + bindings de React
apps/server       API (Effect 4 + SQLite embebido): ingesta, flags, webhook de RevenueCat, métricas
apps/dashboard    Panel (React + Vite): portafolio de apps y detalle por app
```

## Arrancar en local

Requisitos: Bun 1.5 o superior (SQLite y TypeScript nativos).

```bash
bun install
bun run --filter @vdymirlabs/pulso-dashboard build          # el servidor sirve el panel compilado

# Datos de demostración (3 apps, 60 días, SIMULADOS) — opcional
cd apps/server && bun src/seed.ts && cd ../..

ADMIN_TOKEN=elige-un-token-largo bun run dev      # → http://localhost:4318
```

Abre `http://localhost:4318`, entra con tu `ADMIN_TOKEN` y crea una app: obtienes su clave
pública (`pk_…`) y la URL del webhook de RevenueCat.

Abre **Preferencias** desde el menú de la cuenta para elegir el modo claro u oscuro, un tema, una
densidad compacta, colores de gráficos para daltonismo, el idioma, el formato de hora, el período
por defecto y la página con la que se abre Pulso. Se guardan en ese navegador, no en el servidor.

Para trabajar en el panel con recarga en caliente: `bun run dev` en una terminal y
`bun run dev:dashboard` en otra (Vite reenvía `/api` y `/v1` al servidor).

| Variable                                            | Por defecto                                             | Para qué                                                                                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_TOKEN`                                       | Temporal en desarrollo si no hay archivo                | Credencial del propietario para el panel y `/api`. Al rotarlo se cierran las sesiones abiertas con él.                                                               |
| `ADMIN_TOKEN_FILE`                                  | Sin definir                                             | Ruta a un archivo secreto. En producción define este valor o `ADMIN_TOKEN`, nunca ambos.                                                                             |
| `PUBLIC_URL`                                        | `http://localhost:4318`                                 | URL pública (la del webhook que ves en Ajustes). Con `https://`, las cookies de sesión se marcan como `Secure`                                                       |
| `TRUST_PROXY`                                       | Desactivado                                             | Pon `1` detrás de un único proxy inverso que añada `X-Forwarded-For`, para ver la dirección de cada cliente                                                          |
| `PULSO_ALERT_DESTINATIONS`                          | Sin definir                                             | Lista JSON de [destinos](docs/alert-destinations.es.md) para las alertas y los resúmenes. Contiene secretos                                                          |
| `PULSO_ALERT_DESTINATIONS_FILE`                     | Sin definir                                             | Ruta a un fichero con el mismo JSON. Define este valor o `PULSO_ALERT_DESTINATIONS`, nunca ambos                                                                     |
| `PULSO_R8_JAR`, `PULSO_RETRACE`, `PULSO_SYMBOLIZER` | Se buscan en el `PATH`; definidas en la imagen `native` | R8 retrace y `llvm-symbolizer` o `atos` para la [simbolización nativa](docs/symbolication.es.md) de fallos de Android y Apple                                        |
| `DATABASE_PATH`                                     | `apps/server/pulso.db`                                  | Fichero SQLite                                                                                                                                                       |
| `PULSO_OTA_DIR`                                     | `ota` junto a la base                                   | Archivos de las [actualizaciones OTA de Expo](docs/ota.es.md). Las copias los incluyen                                                                               |
| `PULSO_BACKUP_DIR`                                  | Sin definir                                             | Directorio de las [copias de seguridad programadas](apps/website/src/content/docs/es/docs/deploy.md#copias-de-seguridad). Sin él, Pulso no hace ninguna              |
| `PULSO_BACKUP_INTERVAL_HOURS`                       | `24`                                                    | Horas entre copias, de 1 a 720                                                                                                                                       |
| `PULSO_BACKUP_KEEP`                                 | `7`                                                     | Cuántas copias se conservan                                                                                                                                          |
| `PULSO_INGEST_LIMIT`                                | Sin límite                                              | Eventos por minuto que puede enviar cada app, de 60 a 10.000.000. Cada app puede tener [el suyo](apps/website/src/content/docs/es/docs/deploy.md#límites-de-ingesta) |
| `PULSO_MONITORS`                                    | `on`                                                    | `off` detiene todos los [monitores de servicios](docs/service-monitors.es.md) del servidor                                                                           |
| `PULSO_MONITOR_ALLOW`                               | Sin definir                                             | Hosts y redes privadas a los que [pueden llegar los monitores](docs/service-monitors.es.md#servicios-privados). Si no, solo direcciones públicas                     |
| `PULSO_MONITOR_HISTORY_DAYS`                        | `365`                                                   | Días de [historial](docs/service-history.es.md) e [incidentes](docs/service-incidents.es.md), de 7 a 1.095                                                           |
| `PORT`                                              | `4318`                                                  | Puerto                                                                                                                                                               |

### Producción

```bash
curl -fsSLO https://github.com/Vdymir/pulso/releases/latest/download/docker-compose.yml
ADMIN_TOKEN=… PUBLIC_URL=https://pulso.example.invalid docker compose up -d
```

Usa la imagen publicada, `ghcr.io/vdymir/pulso`, para `amd64` y `arm64`. En una copia de este repositorio, `docker compose up -d --build` la compila en su lugar. Para actualizar, ejecuta `docker compose pull` y repite el último comando.

Compose publica solo en `127.0.0.1:4318`. Consulta la [guía de despliegue](apps/website/src/content/docs/es/docs/deploy.md) para guardar el token en un archivo, elegir una versión, hacer copias y actualizar.

Una sola imagen (API + panel) con los datos en un volumen. Sirve en cualquier sitio con disco
persistente (Railway, Fly.io, un VPS…). Ponlo detrás de HTTPS: RevenueCat y los navegadores lo exigen.
Haz copias de seguridad de la base de datos y elige [plazos de conservación](docs/privacy.es.md#conservación) para cada app.

Usa `ADMIN_TOKEN` solo para configurar Pulso y como acceso de emergencia. Invita a tu equipo como miembros con roles y da al servidor MCP y a CI sus propios tokens de API con alcances limitados, como se explica en [Acceso del equipo](apps/website/src/content/docs/es/docs/deploy.md#acceso-del-equipo). En **Seguridad**, los administradores ven recomendaciones para el servidor y un registro de actividad con los inicios de sesión, los accesos denegados y los cambios, que se conserva 365 días. Consulta [Registro de actividad](docs/audit-log.es.md) y [Centro de seguridad](docs/security-center.es.md). **Seguridad → Sistema** muestra el almacenamiento y el tráfico, y `/health` alimenta la comprobación de salud del contenedor: consulta [Salud y estado del sistema](apps/website/src/content/docs/es/docs/deploy.md#salud-y-estado-del-sistema). Nunca pongas un token en una app.

## Usar el SDK

Consulta la [guía de integración modular](docs/integrations.es.md) para instalar los paquetes de npm con la CLI, configurar Expo Router, RevenueCat y experimentos, o subir mapas de código. Si una app solo necesita errores, `init --only errors` instala [solo eso](docs/modules.es.md#instala-solo-lo-que-usas).

```ts
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_…",
  app: { version: "1.4.0" }, // la plataforma se detecta sola
  defaults: { "new-paywall": "control" },
});

pulso.track("workout_completed", { minutes: 32 });
pulso.screen("Progress");
await pulso.identify(user.id, { plan: "free" });
pulso.getFlag("new-paywall"); // "control" hasta que responda la red
pulso.captureException(error); // los no controlados se capturan solos
await pulso.measure("checkout.load", () => loadCheckout());
pulso.markAppReady(); // tiempo de arranque
await pulso.reportBug({ message, screenshot });
```

Guía completa (React, Expo/React Native, Node, privacidad): [`docs/sdk.es.md`](docs/sdk.es.md). Rendimiento y trazas distribuidas: [`docs/performance.es.md`](docs/performance.es.md).

Para que los agentes de IA integren Pulso y consulten métricas, usa el [servidor MCP](docs/mcp.es.md) de `packages/mcp`.

Para que tu agente de programación integre el SDK paso a paso, instala la [skill de integración](skills/README.es.md).

## Conectar RevenueCat

1. En el panel: **App → Ajustes** copia la _URL del webhook_ y el _Authorization header_.
2. En RevenueCat: **Project settings → Integrations → Webhooks → Add**, pega ambos valores
   (opcional: activa la firma y pega el _signing secret_ en Ajustes).
3. Une las identidades. Lo más sencillo es usar el mismo id en los dos sitios:
   ```ts
   await Purchases.logIn(user.id);
   await pulso.identify(user.id);
   ```
   Si usas usuarios anónimos de RevenueCat:
   `pulso.linkRevenueCat(await Purchases.getAppUserID())`.
4. Envía un evento de prueba desde RevenueCat: se acepta y no se guarda (`TEST`).

Con las identidades unidas, el panel cruza ingresos con uso: ingresos por plataforma, ARPU,
conversión a pago, **pagadores afectados por crashes** y usuarios de pago afectados por cada error.

Detalles: se deduplica por `event.id` (RevenueCat reintenta), los reembolsos cuentan como
negativos, el sandbox se excluye salvo que lo pidas, y el MRR se calcula normalizando a 30 días
el último precio de cada suscripción activa (sin contar trials).

## Qué mide

| Área        | Métricas                                                                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Uso         | Usuarios activos, DAU/WAU/MAU, nuevos, sesiones, duración, top eventos y pantallas, propiedades de eventos, embudos, retención por cohortes, línea de tiempo por usuario                       |
| Calidad     | Sesiones y usuarios sin crash (global y **por versión**), incidencias agrupadas con stack, breadcrumbs, versiones y plataformas afectadas; regresiones (una incidencia resuelta que reaparece) |
| Rendimiento | Arranque de la app, carga por pantalla, Web Vitals (LCP, INP, CLS, FCP, TTFB), trazas W3C, rutas HTTP (p50/p95, tasa de error)                                                                 |
| Ingresos    | Brutos, reembolsos, netos, proceeds, MRR/ARR, suscripciones, trials y su conversión, churn, fallos de cobro, MRR en riesgo, ARPU/ARPPU, por producto/tienda/país/plataforma, LTV por cohorte   |
| Producto    | Feature flags con reglas y rollouts por porcentaje; feedback (bugs con captura, ideas)                                                                                                         |
| Portafolio  | Todas tus apps lado a lado: ingresos, MRR, usuarios, salud, incidencias                                                                                                                        |
| Informes    | Paneles guardados por app con cifras, tendencias, listas y desgloses, filtros y rangos de fechas, privados o compartidos ([guía](docs/reports.es.md))                                          |

Los embudos pueden ser abiertos o cerrados, filtrar pasos por propiedades de eventos y desglosarse por plataforma o versión de la app; las rutas de sesión muestran qué hacen los usuarios antes o después de cualquier evento. Consulta [Embudos y rutas](docs/funnels.es.md).

Tus datos se quedan en tu servidor. Pulso limpia emails, tokens y números de tarjeta antes de guardarlos, permite que cada app haga caducar los datos antiguos y exporta o borra todo lo relativo a un usuario para atender solicitudes de acceso y supresión. Consulta [Privacidad y protección de datos](docs/privacy.es.md).

## Capturas

Las capturas usan los datos simulados de `apps/server/src/seed.ts`. Salvo la de ingresos, muestran el panel en inglés; el selector de idioma, en el menú de la cuenta, lo cambia a español.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/18-revenue-es.png" alt="Pestaña de ingresos en español con ingresos netos, MRR, suscripciones, trials y churn"><br><sub><b>Ingresos</b> · ventas de RevenueCat, MRR, trials y churn</sub></td>
    <td width="50%"><img src="docs/screenshots/02-overview.png" alt="Resumen de una app con usuarios activos, sesiones, estabilidad, ingresos y errores"><br><sub><b>Resumen</b> · uso, estabilidad e ingresos de una app</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/05-experiments.png" alt="Experimento A/B que compara la conversión de control y v2 con intervalos de confianza"><br><sub><b>Experimentos</b> · conversión por variante con intervalos de confianza</sub></td>
    <td width="50%"><img src="docs/screenshots/06-funnels.png" alt="Embudo de tres pasos desde abrir la app hasta el paywall y el trial"><br><sub><b>Embudos</b> · conversión y tiempo entre pasos</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/08-errors.png" alt="Incidencias de errores agrupadas con usuarios y versiones afectadas"><br><sub><b>Errores</b> · incidencias agrupadas, regresiones y pagadores afectados</sub></td>
    <td width="50%"><img src="docs/screenshots/10-performance.png" alt="Rendimiento con percentiles de arranque y rutas HTTP lentas"><br><sub><b>Rendimiento</b> · percentiles de arranque y latencia HTTP</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/07-retention.png" alt="Cohortes de retención semanal"><br><sub><b>Retención</b> · cohortes semanales</sub></td>
    <td width="50%"><img src="docs/screenshots/13-user-timeline.png" alt="Perfil de usuario con plan, suscripción, ingresos y sesiones recientes"><br><sub><b>Usuarios</b> · perfil, suscripción y sesiones</sub></td>
  </tr>
</table>

<details>
<summary>Más capturas</summary>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/03-events.png" alt="Explorador de eventos"><br><sub>Eventos</sub></td>
    <td width="50%"><img src="docs/screenshots/04-live.png" alt="Eventos en vivo"><br><sub>En vivo</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/09-error-detail.png" alt="Detalle de una incidencia con usuarios y pagadores afectados, versiones y plataformas"><br><sub>Detalle de un error</sub></td>
    <td width="50%"><img src="docs/screenshots/12-feedback.png" alt="Bandeja de feedback de usuarios"><br><sub>Feedback</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/14-flags.png" alt="Lista de feature flags"><br><sub>Flags</sub></td>
    <td width="50%"><img src="docs/screenshots/15-flag-editor.png" alt="Editor de un feature flag con rollout del 50 %"><br><sub>Editor de flags</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/16-sdk-health.png" alt="Salud de los SDK de JavaScript, Swift y Kotlin"><br><sub>Salud del SDK</sub></td>
    <td width="50%"><img src="docs/screenshots/17-settings.png" alt="Ajustes con la clave pública y los fragmentos del SDK"><br><sub>Ajustes</sub></td>
  </tr>
</table>

</details>

## Respecto a Nexo

Pulso mantiene lo que Nexo hacía bien: cliente que nunca bloquea, cola offline persistente,
backoff con jitter, guardado síncrono de crashes, keepalive al cerrar la página, detección de
portales cautivos, envío uno a uno ante un 400 y cliente desactivado con la misma API. Además:

- **Analítica, sesiones y rendimiento**, que Nexo no tenía.
- **`beforeSend`, `ignoreErrors`, muestreo y límite de errores por minuto** (un bucle de errores
  ya no inunda el servidor).
- **Breadcrumbs** adjuntos a cada error.
- **Captura en Node** (`uncaughtExceptionMonitor`, sin alterar el comportamiento del proceso).
- **Sin preflight CORS ni datos personales en la URL**: todo va por POST `text/plain` y el
  `userId` viaja en el cuerpo.
- **Al desbordar la cola se descarta antes la analítica que los errores.**
- Servidor y panel propios, incluida la integración con RevenueCat.

## Desarrollo

```bash
bun run test        # SDK (unitarios) + servidor (de extremo a extremo con el SDK real)
bun run typecheck
bun run lint        # bun lint, sin avisos
bun fmt             # formato compatible con Prettier
```

Antes de abrir un pull request, lee [CONTRIBUTING.es.md](CONTRIBUTING.es.md).

## Limitaciones conocidas y siguientes pasos

- **Escala**: SQLite va bien para empezar (cientos de miles de eventos al día en un servidor
  modesto). Al crecer, mueve los eventos a ClickHouse o Postgres con TimescaleDB. Todo el SQL está
  en `apps/server/src`.
- **Simbolización** de JavaScript mediante mapas v3 planos. Los binarios nativos necesitan sus propias herramientas de símbolos.
- **Días en UTC** en las series.
- **Histórico de RevenueCat**: solo llega lo que pase después de configurar el webhook. Para
  rellenar el pasado, importa desde la API REST v2 de RevenueCat o desde un export CSV.
- En Node, un crash fatal solo sobrevive al reinicio si pasas un `storage` que escriba en disco de
  forma síncrona.

## Licencia

[MIT](LICENSE) © 2026 Vladimir Castañeda
