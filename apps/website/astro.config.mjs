import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { syncGuides } from "./guides.mjs";
syncGuides();
// The code themes keep their own token colours. Our background is set here too, so contrast is corrected against it.
const codeBackgrounds = { "github-light": "#eef2ed", "github-dark": "#191e1b" };
export default defineConfig({
  // Rewrites `light-dark()` in tokens.css for browsers that do not know it yet, as the dashboard build does.
  vite: { build: { cssTarget: ["chrome111", "edge111", "firefox114", "safari16.4"] } },
  site: process.env.SITE_URL || "https://pulso.vdymirlabs.com",
  devToolbar: { enabled: false },
  integrations: [
    starlight({
      title: "Pulso",
      components: { Head: "./src/DocsHead.astro", SiteTitle: "./src/DocsSiteTitle.astro" },
      expressiveCode: {
        themes: ["github-dark", "github-light"],
        customizeTheme: (theme) => {
          theme.bg = theme.colors["editor.background"] = codeBackgrounds[theme.name];
          return theme;
        },
      },
      customCss: ["./src/fonts.css", "./src/docs.css"],
      sidebar: [
        { label: "Start here", translations: { es: "Primeros pasos" }, items: ["docs", "docs/first-event", "docs/analysis"] },
        {
          label: "Development",
          translations: { es: "Desarrollo" },
          items: [
            "docs/reference/integrations",
            "docs/reference/sdk",
            "docs/reference/remote-config-sdk",
            "docs/reference/remote-config",
            "docs/reference/remote-config-flutter",
            "docs/platforms",
            "docs/reference/deployment-context",
            "docs/reference/release-registry",
            "docs/reference/ota",
            "docs/reference/ota-validate",
            "docs/reference/ota-promote",
            "docs/reference/ota-rollouts",
            "docs/reference/release-comparison",
            "docs/reference/release-recommendations",
            "docs/reference/ota-policies",
            "docs/reference/issue-diagnostics",
            "docs/reference/issue-checkout",
            "docs/reference/issue-reproduction",
            "docs/reference/issue-regression",
            "docs/reference/issue-fixes",
            "docs/reference/issue-verification",
          ],
        },
        {
          label: "AI agents",
          translations: { es: "Agentes de IA" },
          items: ["docs/reference/skill", "docs/reference/mcp", "docs/reference/mcp-tools", "docs/reference/mcp-service-tools"],
        },
        {
          label: "Operations",
          translations: { es: "Operación" },
          items: [
            "docs/deploy",
            "docs/reference/configuration",
            "docs/reference/storage",
            "docs/reference/modules",
            "docs/reference/service-monitors",
            "docs/reference/service-history",
            "docs/reference/service-incidents",
            "docs/reference/incident-impact",
            "docs/reference/backend-traces",
            "docs/reference/backend-logs",
            "docs/reference/distributed-traces",
            "docs/reference/external-probes",
            "docs/reference/alerts",
            "docs/reference/alert-destinations",
            "docs/reference/digests",
            "docs/reference/privacy",
            "docs/reference/stored-data",
            "docs/reference/security",
            "docs/reference/audit-log",
            "docs/reference/security-center",
          ],
        },
      ],
      defaultLocale: "root",
      locales: { root: { label: "English", lang: "en" }, es: { label: "Español" } },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/Vdymir/pulso" }],
    }),
  ],
});
