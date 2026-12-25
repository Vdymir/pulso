import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sources = {
  integrations: {
    files: ["docs/integrations.md", "docs/integrations.es.md"],
    descriptions: [
      "Install Pulso in your app, configure Expo Router, link RevenueCat and measure performance and experiments.",
      "Instala Pulso en tu app, configura Expo Router, conecta RevenueCat y mide el rendimiento y los experimentos.",
    ],
  },
  sdk: {
    files: ["docs/sdk.md", "docs/sdk.es.md"],
    descriptions: [
      "Configure the Pulso JavaScript SDK for React, React Native, Expo and Node.js. Explore the API, consent and sampling options.",
      "Configura el SDK de JavaScript de Pulso para React, React Native, Expo y Node.js. Consulta la API, el consentimiento y el muestreo.",
    ],
  },
  mcp: {
    files: ["docs/mcp.md", "docs/mcp.es.md"],
    descriptions: [
      "Configure the Pulso MCP server for Claude Code, Codex, Cursor or VS Code and explore its tools and permissions.",
      "Configura el servidor MCP de Pulso en Claude Code, Codex, Cursor o VS Code y consulta sus herramientas y permisos.",
    ],
  },
  skill: {
    files: ["skills/README.md", "skills/README.es.md"],
    descriptions: [
      "Install the Pulso integration skill and guide your coding agent through SDK setup, consent and event verification.",
      "Instala la skill de integración de Pulso y guía a tu agente para configurar el SDK, el consentimiento y la verificación de eventos.",
    ],
  },
  alerts: {
    files: ["docs/alerts.md", "docs/alerts.es.md"],
    descriptions: [
      "Get Pulso alerts and digests in Slack, Microsoft Teams, Discord, email or a webhook when an app breaks or its usage or revenue changes.",
      "Recibe alertas y resúmenes de Pulso en Slack, Microsoft Teams, Discord, email o un webhook cuando falla una app o cambian su uso o sus ingresos.",
    ],
  },
  digests: {
    files: ["docs/digests.md", "docs/digests.es.md"],
    descriptions: [
      "Send a daily or weekly summary of your app to Slack, Microsoft Teams, Discord, email or a webhook with Pulso digests.",
      "Envía un resumen diario o semanal de tu app a Slack, Microsoft Teams, Discord, email o un webhook con los resúmenes de Pulso.",
    ],
  },
  privacy: {
    files: ["docs/privacy.md", "docs/privacy.es.md"],
    descriptions: [
      "Learn what Pulso stores, how it scrubs personal data, how long it keeps each kind of data and how to export or erase a user's data.",
      "Descubre qué guarda Pulso, cómo limpia los datos personales, cuánto conserva cada tipo de dato y cómo exportar o borrar los datos de un usuario.",
    ],
  },
  "stored-data": {
    files: ["docs/stored-data.md", "docs/stored-data.es.md"],
    descriptions: [
      "See every kind of data that Pulso stores about your apps and their users, and the setting that decides how long it is kept.",
      "Consulta cada tipo de dato que Pulso guarda sobre tus apps y sus usuarios, y el ajuste que decide cuánto tiempo se conserva.",
    ],
  },
  security: {
    files: ["SECURITY.md", "SECURITY.es.md"],
    descriptions: [
      "Learn how to report Pulso vulnerabilities privately, protect your deployment, choose public keys and verify releases.",
      "Aprende a reportar vulnerabilidades de Pulso en privado, proteger tu instalación, usar las claves públicas y verificar las versiones.",
    ],
  },
  "audit-log": {
    files: ["docs/audit-log.md", "docs/audit-log.es.md"],
    descriptions: [
      "See what the Pulso audit log records, who can read it and how to query it with the API.",
      "Consulta qué guarda el registro de actividad de Pulso, quién puede verlo y cómo leerlo con la API.",
    ],
  },
  "security-center": {
    files: ["docs/security-center.md", "docs/security-center.es.md"],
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
    for (const [slug, { files, descriptions }] of Object.entries(sources)) {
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
        "\n---\n" +
        body;
      writeFileSync(output, markdown);
    }
  }
}
