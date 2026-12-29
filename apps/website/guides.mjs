import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
// The titles are for browser tabs and search results, where the heading of the guide says too little.
const sources = {
  integrations: {
    files: ["docs/integrations.md", "docs/integrations.es.md"],
    titles: ["Add analytics to an Expo or React Native app", "Añade analítica a una app de Expo o React Native"],
    descriptions: [
      "Install Pulso in your app, configure Expo Router, link RevenueCat and measure performance and experiments.",
      "Instala Pulso en tu app, configura Expo Router, conecta RevenueCat y mide el rendimiento y los experimentos.",
    ],
  },
  sdk: {
    files: ["docs/sdk.md", "docs/sdk.es.md"],
    titles: ["JavaScript SDK for React, Expo and Node.js", "SDK de JavaScript para React, Expo y Node.js"],
    descriptions: [
      "Configure the Pulso JavaScript SDK for React, React Native, Expo and Node.js. Explore the API, consent and sampling options.",
      "Configura el SDK de JavaScript de Pulso para React, React Native, Expo y Node.js. Consulta la API, el consentimiento y el muestreo.",
    ],
  },
  "deployment-context": {
    files: ["docs/deployment-context.md", "docs/deployment-context.es.md"],
    titles: ["Track app releases and environments", "Versiones, despliegues y entornos de tu app"],
    descriptions: [
      "Record the release, deployment and environment of every event, error and performance sample in web, iOS, Android, Flutter and Expo.",
      "Registra la versión, el despliegue y el entorno de cada evento, error y muestra de rendimiento en web, iOS, Android, Flutter y Expo.",
    ],
  },
  "release-registry": {
    files: ["docs/release-registry.md", "docs/release-registry.es.md"],
    titles: ["Register app releases and deployments from CI", "Registra versiones y despliegues desde CI"],
    descriptions: [
      "Record the commit, files and deployments behind each release of your app from CI, and find the code that any event ran on.",
      "Registra desde CI el commit, los archivos y los despliegues de cada versión de tu app, y encuentra el código que ejecutó cualquier evento.",
    ],
  },
  ota: {
    files: ["docs/ota.md", "docs/ota.es.md"],
    titles: ["Self-hosted OTA updates for Expo apps", "Actualizaciones OTA para Expo en tu servidor"],
    descriptions: [
      "Publish signed over-the-air updates to Expo apps from your own server with expo-updates, channels, runtime versions and rollbacks.",
      "Publica actualizaciones OTA firmadas en apps de Expo desde tu servidor con expo-updates, canales, versiones de runtime y rollbacks.",
    ],
  },
  "ota-validate": {
    files: ["docs/ota-validate.md", "docs/ota-validate.es.md"],
    titles: ["Validate Expo OTA updates in CI", "Valida actualizaciones OTA de Expo en CI"],
    descriptions: [
      "Check the signature, bundle, assets, runtime version, commit, rollback and test results of an Expo OTA update before you publish it.",
      "Comprueba la firma, el bundle, los assets, el runtime, el commit, el rollback y las pruebas de una actualización OTA de Expo antes de publicarla.",
    ],
  },
  "ota-promote": {
    files: ["docs/ota-promote.md", "docs/ota-promote.es.md"],
    titles: ["Promote Expo OTA updates to production", "Promueve actualizaciones OTA de Expo a producción"],
    descriptions: [
      "Take the Expo export that you tested in preview to production without exporting again, with verified hashes and your own signature.",
      "Lleva a producción el mismo export de Expo que probaste en preview, sin exportar otra vez, con hashes verificados y tu propia firma.",
    ],
  },
  "ota-rollouts": {
    files: ["docs/ota-rollouts.md", "docs/ota-rollouts.es.md"],
    titles: ["Gradual rollouts of Expo OTA updates", "Distribución gradual de actualizaciones OTA de Expo"],
    descriptions: [
      "Offer an Expo update to 5, 25, 50 or 100% of installations from your own server, with pause, resume and rollback, and no tracking.",
      "Ofrece una actualización de Expo al 5, 25, 50 o 100 % de las instalaciones desde tu servidor, con pausa, reanudación y rollback, sin rastreo.",
    ],
  },
  "release-comparison": {
    files: ["docs/release-comparison.md", "docs/release-comparison.es.md"],
    titles: ["Compare two releases or OTA updates", "Compara dos versiones o actualizaciones OTA"],
    descriptions: [
      "See what was different between two app versions or OTA updates: crashes, speed, conversion and purchases, with samples and intervals.",
      "Mira qué fue distinto entre dos versiones o actualizaciones OTA: cierres, velocidad, conversión y compras, con muestras e intervalos.",
    ],
  },
  "release-recommendations": {
    files: ["docs/release-recommendations.md", "docs/release-recommendations.es.md"],
    titles: ["Continue, pause or roll back a release", "Continuar, pausar o revertir una versión"],
    descriptions: [
      "Know whether to continue, pause or roll back an OTA update, with thresholds per app, honest uncertainty and a verified way back.",
      "Sabe si continuar, pausar o revertir una actualización OTA, con umbrales por app, incertidumbre clara y una vuelta atrás verificada.",
    ],
  },
  "ota-policies": {
    files: ["docs/ota-policies.md", "docs/ota-policies.es.md"],
    titles: ["Automatic pauses of an OTA rollout", "Pausas automáticas de una distribución OTA"],
    descriptions: [
      "Let Pulso pause an Expo OTA rollout that is proven to do worse, with an approval you can revoke, and approve every other step in CI.",
      "Permite que Pulso pause una distribución OTA de Expo si se demuestra que va peor, con una aprobación revocable, y aprueba en CI lo demás.",
    ],
  },
  "issue-diagnostics": {
    files: ["docs/issue-diagnostics.md", "docs/issue-diagnostics.es.md"],
    titles: ["Export an app error for debugging", "Exporta un error de tu app para depurarlo"],
    descriptions: [
      "Download a JSON package with the stack, breadcrumbs, release, commit, requests and impact of an app error, without personal data.",
      "Descarga un paquete JSON con la traza, los pasos previos, la versión, el commit y el impacto de un error de tu app, sin datos personales.",
    ],
  },
  "issue-checkout": {
    files: ["docs/issue-checkout.md", "docs/issue-checkout.es.md"],
    titles: ["Check out the exact code of an app error", "Obtén el código exacto de un error de tu app"],
    descriptions: [
      "Copy the exact commit that an app error ran on to a disposable folder, on your machine or in CI, without running any of its code.",
      "Copia el commit exacto que ejecutaba un error de tu app a una carpeta desechable, en tu máquina o en CI, sin ejecutar su código.",
    ],
  },
  "issue-reproduction": {
    files: ["docs/issue-reproduction.md", "docs/issue-reproduction.es.md"],
    titles: ["Reproduce an app error in Expo", "Reproduce un error de tu app en Expo"],
    descriptions: [
      "Make an error of your Expo app happen again on a simulator or phone, by hand or with Agent Device, and record whether it is confirmed.",
      "Repite un error de tu app de Expo en un simulador o teléfono, a mano o con Agent Device, y anota si quedó confirmado.",
    ],
  },
  "issue-regression": {
    files: ["docs/issue-regression.md", "docs/issue-regression.es.md"],
    titles: ["Regression test for an app error", "Prueba de regresión de un error de tu app"],
    descriptions: [
      "Turn a confirmed error of your Expo app into an E2E test, and prove that it fails without the fix and passes with it.",
      "Convierte un error confirmado de tu app de Expo en una prueba de E2E y demuestra que falla sin la corrección y pasa con ella.",
    ],
  },
  "issue-fixes": {
    files: ["docs/issue-fixes.md", "docs/issue-fixes.es.md"],
    titles: ["Link an app error to its fix", "Vincula un error de tu app con su corrección"],
    descriptions: [
      "Keep the regression test, pull request, commit, CI result and deployments of a fix next to the app error that it fixes.",
      "Guarda la prueba de regresión, el pull request, el commit, el resultado de CI y los despliegues junto al error que corrigen.",
    ],
  },
  "issue-verification": {
    files: ["docs/issue-verification.md", "docs/issue-verification.es.md"],
    titles: ["Check whether an app fix worked", "Comprueba si una corrección funcionó"],
    descriptions: [
      "See with production data whether an error stopped in the versions that have its fix, how much use that takes and its limits.",
      "Comprueba con datos de producción si un error dejó de ocurrir en las versiones corregidas, cuánto uso hace falta y sus límites.",
    ],
  },
  "service-history": {
    files: ["docs/service-history.md", "docs/service-history.es.md"],
    titles: ["Availability, latency and certificates of your backend", "Disponibilidad, latencia y certificados de tu backend"],
    descriptions: [
      "What Pulso counts as up, down and unknown, how it measures the time to answer, and when a TLS certificate expires.",
      "Qué cuenta Pulso como activo, caído y desconocido, cómo mide el tiempo de respuesta y cuándo caduca un certificado TLS.",
    ],
  },
  "service-incidents": {
    files: ["docs/service-incidents.md", "docs/service-incidents.es.md"],
    titles: ["Incidents, maintenance and notices of your backend", "Incidentes, mantenimiento y avisos de tu backend"],
    descriptions: [
      "When an outage of your backend begins and ends for Pulso, who takes care of it, and when it notifies you, or stays quiet.",
      "Cuándo empieza y termina para Pulso una caída de tu backend, quién se ocupa y cuándo te avisa o se queda en silencio.",
    ],
  },
  "incident-impact": {
    files: ["docs/incident-impact.md", "docs/incident-impact.es.md"],
    titles: ["What happened in your app while a service was down", "Qué pasó en tu app mientras un servicio estaba caído"],
    descriptions: [
      "Compare requests, errors and conversion during an outage of your backend with the days before, and see how strong the evidence is.",
      "Compara peticiones, errores y conversión durante una caída de tu backend con los días anteriores, y mira qué fuerza tienen los indicios.",
    ],
  },
  "backend-traces": {
    files: ["docs/backend-traces.md", "docs/backend-traces.es.md"],
    titles: ["OpenTelemetry traces of your backend", "Trazas de OpenTelemetry de tu backend"],
    descriptions: [
      "Send the traces of your backend to your own server with OpenTelemetry: Node.js, the Collector, sampling, privacy and limits.",
      "Envía las trazas de tu backend a tu propio servidor con OpenTelemetry: Node.js, el Collector, muestreo, privacidad y límites.",
    ],
  },
  configuration: {
    files: ["docs/configuration.md", "docs/configuration.es.md"],
    titles: ["Settings of the server", "Ajustes del servidor"],
    descriptions: [
      "Every environment variable of a Pulso server, with its default value and what it changes.",
      "Todas las variables de entorno de un servidor de Pulso, con su valor por defecto y lo que cambian.",
    ],
  },
  "external-probes": {
    files: ["docs/external-probes.md", "docs/external-probes.es.md"],
    titles: ["Know when your Pulso server itself is down", "Entérate si se cae tu propio servidor de Pulso"],
    descriptions: [
      "Run a small probe on another machine that watches your Pulso server and tells you by itself: setup, cron, CI, security and limits.",
      "Ejecuta una sonda pequeña en otra máquina que vigila tu servidor de Pulso y te avisa por su cuenta: puesta en marcha, cron, CI y límites.",
    ],
  },
  "service-monitors": {
    files: ["docs/service-monitors.md", "docs/service-monitors.es.md"],
    titles: ["Monitor the backend of your app over HTTP", "Monitoriza por HTTP el backend de tu app"],
    descriptions: [
      "Check your backend services from your own Pulso server: intervals, expected answers, private services, security and limits.",
      "Comprueba tus servicios de backend desde tu servidor de Pulso: intervalos, respuestas esperadas, servicios privados, seguridad y límites.",
    ],
  },
  mcp: {
    files: ["docs/mcp.md", "docs/mcp.es.md"],
    titles: ["MCP server for app analytics and errors", "Servidor MCP de analítica y errores"],
    descriptions: [
      "Configure the Pulso MCP server for Claude Code, Codex, Cursor or VS Code, with its permissions and security model.",
      "Configura el servidor MCP de Pulso en Claude Code, Codex, Cursor o VS Code, con sus permisos y su modelo de seguridad.",
    ],
  },
  "mcp-tools": {
    files: ["docs/mcp-tools.md", "docs/mcp-tools.es.md"],
    titles: ["MCP server tools and what to ask", "Herramientas del servidor MCP y qué preguntar"],
    descriptions: [
      "Every tool of the Pulso MCP server: ask an AI agent about errors, releases, performance, usage, revenue and feedback.",
      "Todas las herramientas del servidor MCP de Pulso: pregunta a un agente por errores, versiones, rendimiento, uso, ingresos y comentarios.",
    ],
  },
  "mcp-service-tools": {
    files: ["docs/mcp-service-tools.md", "docs/mcp-service-tools.es.md"],
    titles: ["MCP tools for backend services", "Herramientas MCP para servicios de backend"],
    descriptions: [
      "Ask an AI agent what is down in your backend, since when, and what happened in the app during an outage.",
      "Pregunta a un agente de IA qué está caído en tu backend, desde cuándo y qué pasó en la app durante una caída.",
    ],
  },
  skill: {
    files: ["skills/README.md", "skills/README.es.md"],
    titles: ["Agent Skill to add app analytics", "Agent Skill para integrar analítica en tu app"],
    descriptions: [
      "Install the Pulso integration skill and guide your coding agent through SDK setup, consent and event verification.",
      "Instala la skill de integración de Pulso y guía a tu agente para configurar el SDK, el consentimiento y la verificación de eventos.",
    ],
  },
  alerts: {
    files: ["docs/alerts.md", "docs/alerts.es.md"],
    titles: ["Crash and revenue alerts in Slack or Discord", "Alertas de errores e ingresos en Slack o Discord"],
    descriptions: [
      "Get Pulso alerts in Slack, Teams, Discord, Telegram, WhatsApp, email or a webhook when an app breaks or its usage or revenue changes.",
      "Recibe alertas de Pulso en Slack, Teams, Discord, Telegram, WhatsApp, email o un webhook cuando falla una app o cambian su uso o sus ingresos.",
    ],
  },
  "alert-destinations": {
    files: ["docs/alert-destinations.md", "docs/alert-destinations.es.md"],
    titles: ["Send alerts to Slack, WhatsApp, GitHub or Jira", "Envía alertas a Slack, WhatsApp, GitHub o Jira"],
    descriptions: [
      "Connect Pulso alerts to Slack, Teams, Discord, Telegram, WhatsApp, email or a webhook, and open GitHub or Jira issues.",
      "Conecta las alertas de Pulso con Slack, Teams, Discord, Telegram, WhatsApp, email o un webhook, y abre incidencias en GitHub o Jira.",
    ],
  },
  digests: {
    files: ["docs/digests.md", "docs/digests.es.md"],
    titles: ["Daily and weekly app summaries", "Resúmenes diarios y semanales de tu app"],
    descriptions: [
      "Send a daily or weekly summary of your app to Slack, Teams, Discord, Telegram, email or a webhook with Pulso digests.",
      "Envía un resumen diario o semanal de tu app a Slack, Teams, Discord, Telegram, email o un webhook con los resúmenes de Pulso.",
    ],
  },
  modules: {
    files: ["docs/modules.md", "docs/modules.es.md"],
    titles: ["Use only error tracking, analytics or flags", "Usa solo errores, analítica o flags"],
    descriptions: [
      "Choose which parts of Pulso each app uses, such as only error tracking, and see just those sections in the dashboard.",
      "Elige qué partes de Pulso usa cada app, como solo el seguimiento de errores, y ve únicamente esas secciones en el dashboard.",
    ],
  },
  privacy: {
    files: ["docs/privacy.md", "docs/privacy.es.md"],
    titles: ["Privacy and data protection in app analytics", "Privacidad y protección de datos en analítica"],
    descriptions: [
      "Learn what Pulso stores, how it scrubs personal data, how long it keeps each kind of data and how to export or erase a user's data.",
      "Descubre qué guarda Pulso, cómo limpia los datos personales, cuánto conserva cada tipo de dato y cómo exportar o borrar los datos de un usuario.",
    ],
  },
  "stored-data": {
    files: ["docs/stored-data.md", "docs/stored-data.es.md"],
    titles: ["What app data is stored, and for how long", "Qué datos de tu app se guardan y cuánto tiempo"],
    descriptions: [
      "See every kind of data that Pulso stores about your apps and their users, and the setting that decides how long it is kept.",
      "Consulta cada tipo de dato que Pulso guarda sobre tus apps y sus usuarios, y el ajuste que decide cuánto tiempo se conserva.",
    ],
  },
  security: {
    files: ["SECURITY.md", "SECURITY.es.md"],
    titles: ["Security policy and safe deployment", "Política de seguridad e instalación segura"],
    descriptions: [
      "Learn how to report Pulso vulnerabilities privately, protect your deployment, choose public keys and verify releases.",
      "Aprende a reportar vulnerabilidades de Pulso en privado, proteger tu instalación, usar las claves públicas y verificar las versiones.",
    ],
  },
  "audit-log": {
    files: ["docs/audit-log.md", "docs/audit-log.es.md"],
    titles: ["Audit log: what it records and its API", "Registro de actividad: qué guarda y su API"],
    descriptions: [
      "See what the Pulso audit log records, who can read it and how to query it with the API.",
      "Consulta qué guarda el registro de actividad de Pulso, quién puede verlo y cómo leerlo con la API.",
    ],
  },
  "security-center": {
    files: ["docs/security-center.md", "docs/security-center.es.md"],
    titles: ["Security Center checks and how to fix them", "Centro de seguridad: comprobaciones y soluciones"],
    descriptions: [
      "Understand each check of the Pulso Security Center, its levels and how to fix what it finds.",
      "Entiende cada comprobación del Centro de seguridad de Pulso, sus niveles y cómo corregir lo que encuentra.",
    ],
  },
};

// Materialize the repository guides before Starlight scans its content collection.
export function syncGuides() {
  for (const [locale, index] of [
    ["", 0],
    ["es/", 1],
  ]) {
    const base = locale + "docs/reference/";
    const folder = join(root, "apps/website/src/content/docs", base);
    mkdirSync(folder, { recursive: true });
    for (const [slug, { files, titles, descriptions }] of Object.entries(sources)) {
      const file = files[index];
      const [heading, , , ...lines] = readFileSync(join(root, file), "utf8").split("\n");
      const body = lines.join("\n").replace(/\]\((?!https?:|#)([^)#]+)(#[^)]*)?\)/g, (_, path, hash = "") => {
        const target = resolve("/", dirname(file), path).slice(1);
        const local = Object.entries(sources).find(([, guide]) => guide.files[index] === target);
        const href = local ? "/" + base + local[0] + "/" : "https://github.com/Vdymir/pulso/blob/main/" + target;
        return "](" + href + hash + ")";
      });
      const output = join(folder, slug + ".md");
      const markdown =
        "---\ntitle: " +
        JSON.stringify(heading.slice(2)) +
        "\ndescription: " +
        JSON.stringify(descriptions[index]) +
        "\nhead:\n  - tag: title\n    content: " +
        JSON.stringify(titles[index] + " | Pulso") +
        "\n---\n" +
        body;
      writeFileSync(output, markdown);
    }
  }
}
