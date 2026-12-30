export const remoteConfigSources = {
  "remote-config": {
    files: ["docs/remote-config.md", "docs/remote-config.es.md"],
    titles: ["Remote Config API for typed app settings", "API de Remote Config para ajustes tipados"],
    descriptions: [
      "Publish typed per-environment configuration snapshots with optimistic concurrency, audit history, rollbacks and ETag delivery.",
      "Publica instantáneas de configuración tipadas por entorno con concurrencia optimista, historial de auditoría, rollbacks y entrega con ETag.",
    ],
  },
  "remote-config-sdk": {
    files: ["docs/remote-config-sdk.md", "docs/remote-config-sdk.es.md"],
    titles: ["Remote Config in your app", "Remote Config en tu app"],
    descriptions: [
      "Read typed Remote Config values in JavaScript, React and Expo, with local defaults, a cache for offline starts and automatic refreshes.",
      "Lee valores tipados de Remote Config en JavaScript, React y Expo, con valores locales, caché para arrancar sin conexión y refrescos automáticos.",
    ],
  },
  "remote-config-flutter": {
    files: ["docs/remote-config-flutter.md", "docs/remote-config-flutter.es.md"],
    titles: ["Flutter Remote Config", "Remote Config en Flutter"],
    descriptions: [
      "Read typed Remote Config values in Flutter with local defaults, ETag caching, refresh intervals and feature flags unchanged.",
      "Lee valores tipados de Remote Config en Flutter con valores locales, caché ETag, intervalos de actualización y feature flags sin cambios.",
    ],
  },
};
