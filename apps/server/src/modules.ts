// Modules: the parts of Pulso an app uses. Turning one off only hides it from the dashboard. The server keeps accepting
// and storing its data, so nothing is lost when a module comes back or an old build of the app still sends it.
import { z } from "zod";
import { type DB, parse } from "./db.ts";

export const MODULES = ["errors", "analytics", "performance", "flags", "feedback", "revenue"] as const;
export type Module = (typeof MODULES)[number];

/** At least one module, without repeats and in the order of `MODULES`. */
export const modulesSchema = z
  .array(z.enum(MODULES))
  .min(1)
  .transform((list) => MODULES.filter((m) => list.includes(m)));

/** The column: null means every module, also the ones that future versions add. */
export const storedModules = (modules: Module[]): string | null =>
  modules.length === MODULES.length ? null : JSON.stringify(modules);

/** The app's modules. A name this version does not know is ignored. */
export const modulesOf = (app: { modules: string | null }): Module[] => {
  const list = parse<unknown>(app.modules);
  const known = Array.isArray(list) ? MODULES.filter((m) => list.includes(m)) : [];
  return known.length > 0 ? known : [...MODULES];
};

/** When each module last got data, or null. Flags are read by apps and send nothing, so they are not here. */
export const createModuleActivity = (db: DB) => {
  const last = {
    errors: db.prepare("SELECT MAX(ts) at FROM errors WHERE app_id = ?"),
    analytics: db.prepare("SELECT MAX(ts) at FROM events WHERE app_id = ?"),
    performance: db.prepare("SELECT MAX(ts) at FROM perf WHERE app_id = ?"),
    feedback: db.prepare("SELECT MAX(created_at) at FROM feedback WHERE app_id = ?"),
    revenue: db.prepare("SELECT MAX(ts) at FROM revenue_events WHERE app_id = ?"),
  } satisfies Partial<Record<Module, unknown>>;
  return (appId: string) =>
    Object.fromEntries(
      Object.entries(last).map(([module, query]) => [
        module,
        (query.get(appId) as { at: number | null } | undefined)?.at ?? null,
      ]),
    ) as Record<keyof typeof last, number | null>;
};
