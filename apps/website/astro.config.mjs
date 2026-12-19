import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { syncGuides } from "./guides.mjs";
syncGuides();
export default defineConfig({
  site: process.env.SITE_URL || "https://pulso.vdymirlabs.com",
  devToolbar: { enabled: false },
  integrations: [
    starlight({
      title: "Pulso",
      components: { Head: "./src/DocsHead.astro", SiteTitle: "./src/DocsSiteTitle.astro" },
      customCss: ["./src/fonts.css", "./src/docs.css"],
      sidebar: [
        { label: "Start here", translations: { es: "Primeros pasos" }, items: ["docs", "docs/first-event", "docs/analysis"] },
        {
          label: "Development",
          translations: { es: "Desarrollo" },
          items: ["docs/reference/integrations", "docs/reference/sdk", "docs/platforms"],
        },
        { label: "AI agents", translations: { es: "Agentes de IA" }, items: ["docs/reference/skill", "docs/reference/mcp"] },
        {
          label: "Operations",
          translations: { es: "Operación" },
          items: ["docs/deploy", "docs/reference/privacy", "docs/reference/security"],
        },
      ],
      defaultLocale: "root",
      locales: { root: { label: "English", lang: "en" }, es: { label: "Español" } },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/Vdymir/pulso" }],
    }),
  ],
});
