import { Effect } from "effect";
import { z } from "zod";
import { canAccessApp, type Principal } from "../access.ts";
import { eraseApp } from "../erase.ts";
import { incidents } from "../incidents.ts";
import { ingestLimitSchema } from "../ingest-limits.ts";
import { rangeOf } from "../metrics.ts";
import { modulesOf, modulesSchema, storedModules } from "../modules.ts";
import { privacySchema } from "../privacy.ts";
import type { AppRow, Services } from "../services.ts";
import { shortId, token } from "../util.ts";
import { days, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/** The portfolio, apps and their settings. */
export const appRoutes = (
  { add, get, requireApp, scoped }: Router,
  { db, config, privacy, now, limits, metrics, moduleActivity, appById, ota }: Services,
) => {
  /** App settings. The RevenueCat webhook secret is only shown to principals that can manage apps. */
  const publicApp = (a: AppRow, principal: Principal | null) => ({
    id: a.id,
    name: a.name,
    publicKey: a.public_key,
    createdAt: a.created_at,
    modules: modulesOf(a),
    revenueCat: {
      webhookUrl: `${config.publicUrl.replace(/\/+$/, "")}/v1/integrations/revenuecat/${a.id}`,
      authorizationHeader: principal?.permissions.has("manage") ? a.rc_webhook_auth : null,
      signingSecretConfigured: !!a.rc_signing_secret,
    },
  });

  get(
    "/api/portfolio/incidents",
    (c) => {
      const page = Number(c.query("page") ?? 0);
      const filter = c.query("filter") ?? "all";
      if (!Number.isSafeInteger(page) || page < 0 || page > 1_000_000 || !["all", "regressed", "fatal"].includes(filter))
        return json({ error: "Invalid incident filter or page" }, 400);
      return json(incidents(db, c.principal ? c.principal.appIds : [], rangeOf(days(c), now()), filter, page));
    },
    { heavy: true },
  );
  get("/api/portfolio", (c) => json(metrics.portfolio(rangeOf(days(c)), c.principal?.appIds ?? null)), { heavy: true });

  get("/api/apps", (c) =>
    json(
      (db.prepare("SELECT * FROM apps ORDER BY created_at").all() as AppRow[])
        .filter((a) => !c.principal || canAccessApp(c.principal, a.id))
        .map((a) => publicApp(a, c.principal)),
    ),
  );

  add(
    "POST",
    "/api/apps",
    (c) =>
      Effect.gen(function* () {
        // A principal limited to some apps cannot create more.
        if (c.principal?.appIds !== null) return json({ error: "forbidden" }, 403);
        const body = z
          .object({ name: z.string().trim().min(1).max(80), modules: modulesSchema.optional() })
          .safeParse(yield* c.body);
        if (!body.success)
          return json(
            { error: body.error.issues[0]?.path[0] === "modules" ? "Choose at least one module" : "Name is required" },
            400,
          );
        const row: AppRow = {
          id: shortId(),
          name: body.data.name,
          public_key: token("pk_"),
          rc_webhook_auth: token("rcw_", 24),
          rc_signing_secret: null,
          created_at: now(),
          modules: body.data.modules ? storedModules(body.data.modules) : null,
        };
        db.prepare(
          "INSERT INTO apps (id, name, public_key, rc_webhook_auth, rc_signing_secret, created_at, modules) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).run(row.id, row.name, row.public_key, row.rc_webhook_auth, row.rc_signing_secret, row.created_at, row.modules);
        c.audit.target = row.id;
        c.audit.appId = row.id;
        c.audit.details = { name: row.name, ...(row.modules ? { modules: modulesOf(row) } : {}) };
        return json(publicApp(row, c.principal), 201);
      }),
    { guard: "manage", audit: "app.create" },
  );

  get("/api/apps/:appId", (c) => {
    const a = requireApp(c);
    return a ? json(publicApp(a, c.principal)) : json({ error: "not found" }, 404);
  });

  add(
    "PATCH",
    "/api/apps/:appId",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = z
          .object({
            name: z.string().trim().min(1).max(80).optional(),
            rcSigningSecret: z.string().max(200).nullable().optional(),
            modules: modulesSchema.optional(),
          })
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid data" }, 400);
        if (body.data.name) db.prepare("UPDATE apps SET name = ? WHERE id = ?").run(body.data.name, a.id);
        if (body.data.rcSigningSecret !== undefined)
          db.prepare("UPDATE apps SET rc_signing_secret = ? WHERE id = ?").run(body.data.rcSigningSecret || null, a.id);
        if (body.data.modules) db.prepare("UPDATE apps SET modules = ? WHERE id = ?").run(storedModules(body.data.modules), a.id);
        // Record that the signing secret changed, never its value.
        c.audit.details = {
          ...(body.data.name ? { name: body.data.name } : {}),
          ...(body.data.rcSigningSecret !== undefined ? { signingSecret: body.data.rcSigningSecret ? "set" : "removed" } : {}),
          ...(body.data.modules ? { modules: body.data.modules } : {}),
        };
        return json(publicApp(appById.get(a.id) as AppRow, c.principal));
      }),
    { guard: "manage", audit: "app.update" },
  );

  add(
    "POST",
    "/api/apps/:appId/rotate-key",
    (c) => {
      const a = requireApp(c);
      if (!a) return json({ error: "not found" }, 404);
      db.prepare("UPDATE apps SET public_key = ? WHERE id = ?").run(token("pk_"), a.id);
      return json(publicApp(appById.get(a.id) as AppRow, c.principal));
    },
    { guard: "manage", audit: "app.rotate_key" },
  );

  add(
    "DELETE",
    "/api/apps/:appId",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        yield* eraseApp(db, a.id);
        yield* ota.removeFiles(a.id);
        c.audit.details = { name: a.name };
        return noContent();
      }),
    { guard: "manage", audit: "app.delete", finishes: true },
  );

  scoped("modules", (_c, a) => json({ modules: modulesOf(a), lastData: moduleActivity(a.id) }));
  scoped("privacy", (_c, a) => json(privacy.settings(a.id)));
  add(
    "PUT",
    "/api/apps/:appId/privacy",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = privacySchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid privacy settings" }, 400);
        privacy.save(a.id, body.data);
        // Apply shorter retention right away instead of waiting for the hourly sweep.
        const deleted = yield* privacy.sweepApp(a.id);
        c.audit.details = { ...body.data, deleted };
        return json({ ...privacy.settings(a.id), deleted });
      }),
    { guard: "manage", audit: "privacy.update" },
  );
  scoped("limits", (_c, a) => json(limits.settings(a.id)));
  add(
    "PUT",
    "/api/apps/:appId/limits",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = ingestLimitSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid ingest limit" }, 400);
        limits.save(a.id, body.data.eventsPerMinute);
        c.audit.details = body.data;
        return json(limits.settings(a.id));
      }),
    { guard: "manage", audit: "app.limits" },
  );
};
