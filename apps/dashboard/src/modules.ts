// The parts of Pulso an app uses, and the sections each one shows.
import type { AppInfo, Module } from "./api.ts";
import { tr } from "./locale.ts";

/** Every module, in the order of the server (apps/server/src/modules.ts). */
export const MODULES: { id: Module; name: string; hint: string }[] = [
  {
    id: "errors",
    name: tr("Errors", "Errores"),
    hint: tr("Crashes, exceptions and releases.", "Fallos, excepciones y versiones."),
  },
  {
    id: "analytics",
    name: tr("Analytics", "Analítica"),
    hint: tr(
      "Events, funnels, retention, attribution, users, live and reports.",
      "Eventos, embudos, retención, atribución, usuarios, en vivo e informes.",
    ),
  },
  {
    id: "performance",
    name: tr("Performance", "Rendimiento"),
    hint: tr("Startup, screens and requests.", "Arranque, pantallas y peticiones."),
  },
  {
    id: "flags",
    name: "Flags",
    hint: tr("Feature flags. With Analytics, also experiments.", "Feature flags. Con Analítica, también experimentos."),
  },
  {
    id: "feedback",
    name: tr("Feedback", "Opiniones"),
    hint: tr("Messages from users. With Analytics, also surveys.", "Mensajes de usuarios. Con Analítica, también encuestas."),
  },
  {
    id: "revenue",
    name: tr("Revenue", "Ingresos"),
    hint: tr("Purchases from RevenueCat, without an SDK.", "Compras desde RevenueCat, sin SDK."),
  },
];
export const ALL_MODULES = MODULES.map((m) => m.id);

/** The app's modules. An answer without them means all. */
export const modulesOf = (app: Pick<AppInfo, "modules">): Module[] => app.modules ?? ALL_MODULES;

/** Whether an app with these modules shows something that needs every module in `needs`. */
export const shows = (modules: Module[], needs: Module[] = []) => needs.every((m) => modules.includes(m));

/**
 * What this browser last knew of an app that hides something, so that opening it does not show every section for a
 * moment. Null without a record.
 */
const KEY = "pulso:modules";
const read = (): Record<string, Module[]> => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return stored && typeof stored === "object" ? (stored as Record<string, Module[]>) : {};
  } catch {
    return {};
  }
};
export const rememberedModules = (appId: string): Module[] | null => {
  const list = read()[appId];
  return Array.isArray(list) ? list : null;
};
export const rememberModules = (appId: string, modules: Module[]) => {
  const { [appId]: before, ...others } = read();
  if (modules.length === ALL_MODULES.length && !before) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(modules.length === ALL_MODULES.length ? others : { ...others, [appId]: modules }));
  } catch {
    // Private mode or a full storage: the sections settle once the app loads.
  }
};
