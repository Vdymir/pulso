import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
export default defineConfig({
  site: process.env.SITE_URL,
  devToolbar: { enabled: false },
  integrations: [
    starlight({
      title: "Pulso",
      defaultLocale: "root",
      locales: { root: { label: "English", lang: "en" }, es: { label: "Español" } },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/Vdymir/pulso" }],
    }),
  ],
});
