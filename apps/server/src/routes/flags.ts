import { Effect } from "effect";
import { json as toJson } from "../db.ts";
import { flagSchema } from "../flags.ts";
import type { Services } from "../services.ts";
import { json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/** Feature flags. */
export const flagRoutes = ({ add, requireApp, scoped }: Router, { db, now, loadFlags }: Services) => {
  scoped("flags", (c, a) => json(loadFlags(a.id)));

  add(
    "PUT",
    "/api/apps/:appId/flags/:key",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const key = c.param("key");
        if (!/^[a-zA-Z0-9_.:-]{1,80}$/.test(key)) return json({ error: "Invalid key (letters, numbers, _ . : -)" }, 400);
        const parsed = flagSchema.safeParse(yield* c.body);
        if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid flag" }, 400);
        const f = parsed.data;
        db.prepare(
          `INSERT INTO flags (app_id, key, type, default_value, enabled, rules, rollout, description, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (app_id, key) DO UPDATE SET type = excluded.type, default_value = excluded.default_value, enabled = excluded.enabled,
           rules = excluded.rules, rollout = excluded.rollout, description = excluded.description, updated_at = excluded.updated_at`,
        ).run(
          a.id,
          key,
          f.type,
          toJson(f.defaultValue),
          f.enabled ? 1 : 0,
          toJson(f.rules),
          toJson(f.rollout),
          f.description ?? null,
          now(),
        );
        c.audit.details = { type: f.type, enabled: f.enabled, rules: f.rules.length, rollout: f.rollout ?? null };
        return json({ key, ...f });
      }),
    { audit: "flag.update" },
  );

  add(
    "DELETE",
    "/api/apps/:appId/flags/:key",
    (c) => {
      db.prepare("DELETE FROM flags WHERE app_id = ? AND key = ?").run(c.param("appId"), c.param("key"));
      return noContent();
    },
    { audit: "flag.delete" },
  );
};
