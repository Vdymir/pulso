import { sdkHealth } from "./health.ts";
import { gunzipSync } from "node:zlib";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { z } from "zod";
import { type DB, json, parse } from "./db.ts";
import { evaluateAll, type FlagDef, flagSchema } from "./flags.ts";
import { batchSchema, createIngest, feedbackSchema } from "./ingest.ts";
import { eraseUser } from "./erase.ts";
import { experiment } from "./experiment.ts";
import { createMetrics, rangeOf } from "./metrics.ts";
import { createRevenueCat, verifyAuthorization, verifySignature } from "./revenuecat.ts";
import { safeEqual, shortId, token } from "./util.ts";

export interface Config {
  adminToken: string;
  /** URL pública del servidor (para mostrar la URL del webhook). */
  publicUrl: string;
}

type AppRow = {
  id: string;
  name: string;
  public_key: string;
  rc_webhook_auth: string;
  rc_signing_secret: string | null;
  created_at: number;
};

export const createApp = (db: DB, config: Config) => {
  const app = new Hono();
  const health=sdkHealth(db);
  const ingest = createIngest(db);
  const metrics = createMetrics(db);
  const rc = createRevenueCat(db);

  const appByKey = db.prepare("SELECT * FROM apps WHERE public_key = ?");
  const appById = db.prepare("SELECT * FROM apps WHERE id = ?");
  const flagRows = db.prepare("SELECT * FROM flags WHERE app_id = ? ORDER BY key");

  const loadFlags = (appId: string): FlagDef[] =>
    (flagRows.all(appId) as Record<string, any>[]).map((f) => ({
      key: f.key,
      type: f.type,
      defaultValue: parse(f.default_value) as FlagDef["defaultValue"],
      enabled: f.enabled === 1,
      description: f.description ?? undefined,
      rules: parse(f.rules) ?? [],
      rollout: parse(f.rollout),
    }));

  /** El cuerpo llega como text/plain (para evitar el preflight de CORS): se parsea aquí. */
  const readBody = async (c: Context) => {
    try {
      return JSON.parse(await c.req.text()) as unknown;
    } catch {
      return undefined;
    }
  };

  // ───────── API pública del SDK (/v1) ─────────

  app.use("/v1/*", cors({ origin: "*", allowMethods: ["POST", "OPTIONS"], maxAge: 86_400 }));

  const sdkApp = (c: Context): AppRow | null => {
    const key = c.req.query("key") ?? c.req.header("x-pulso-key");
    return key ? ((appByKey.get(key) as AppRow | undefined) ?? null) : null;
  };

  app.post(
    "/v1/ingest",
    bodyLimit({ maxSize: 1_000_000, onError: (c) => c.json({ error: "payload too large" }, 413) }),
    async (c) => {
      const a = sdkApp(c);
      if (!a) return c.json({ error: "invalid key" }, 401);
      const start=performance.now();
      let body: unknown;
      if (c.req.query("gzip") === "1") {
        try {
          body = JSON.parse(gunzipSync(new Uint8Array(await c.req.arrayBuffer()), { maxOutputLength: 1_000_000 }).toString());
        } catch {
          return c.json({ error: "invalid gzip batch" }, 400);
        }
      } else body = await readBody(c);
      const parsed = batchSchema.safeParse(body);
      if (!parsed.success) return c.json({ error: "invalid batch" }, 400);
      // Los eventos inválidos se descartan uno a uno y el resto se acepta (200), sin ida y vuelta extra.
      const counts=ingest.ingestEvents(a.id, parsed.data.device, parsed.data.events);
      health.record(a.id,body,parsed.data.events,counts.accepted,counts.rejected,start);
      return c.json(counts);
    },
  );

  app.post("/v1/flags", async (c) => {
    const a = sdkApp(c);
    if (!a) return c.json({ error: "invalid key" }, 401);
    const body = (await readBody(c)) as { context?: Record<string, unknown>; etag?: unknown } | undefined;
    const context: Record<string, string> = {};
    for (const [k, v] of Object.entries(body?.context ?? {})) if (typeof v === "string") context[k] = v.slice(0, 200);
    const result = evaluateAll(loadFlags(a.id), context);
    if (body?.etag === result.etag) return c.json({ notModified: true });
    return c.json(result);
  });

  app.post(
    "/v1/feedback",
    bodyLimit({ maxSize: 10_000_000, onError: (c) => c.json({ message: "Screenshot is too large" }, 413) }),
    async (c) => {
      const a = sdkApp(c);
      if (!a) return c.json({ message: "invalid key" }, 401);
      const parsed = feedbackSchema.safeParse(await readBody(c));
      if (!parsed.success) return c.json({ message: parsed.error.issues[0]?.message ?? "Invalid feedback" }, 422);
      return c.json(ingest.ingestFeedback(a.id, parsed.data));
    },
  );

  // ───────── RevenueCat ─────────

  app.post("/v1/integrations/revenuecat/:appId", async (c) => {
    const a = appById.get(c.req.param("appId")) as AppRow | undefined;
    if (!a) return c.json({ error: "unknown app" }, 404);
    if (!verifyAuthorization(a.rc_webhook_auth, c.req.header("authorization"))) return c.json({ error: "unauthorized" }, 401);
    const raw = await c.req.text();
    if (a.rc_signing_secret && !verifySignature(a.rc_signing_secret, raw, c.req.header("x-revenuecat-webhook-signature"))) {
      return c.json({ error: "invalid signature" }, 401);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid json" }, 400);
    }
    return c.json({ ok: true, ...rc.store(a.id, payload) });
  });

  // ───────── API del dashboard (/api, con ADMIN_TOKEN) ─────────

  app.use("/api/*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!given || !safeEqual(given, config.adminToken)) return c.json({ error: "unauthorized" }, 401);
    await next();
  });

  const days = (c: Context) => Number(c.req.query("days") ?? 30);
  const publicApp = (a: AppRow) => ({
    id: a.id,
    name: a.name,
    publicKey: a.public_key,
    createdAt: a.created_at,
    revenueCat: {
      webhookUrl: `${config.publicUrl.replace(/\/+$/, "")}/v1/integrations/revenuecat/${a.id}`,
      authorizationHeader: a.rc_webhook_auth,
      signingSecretConfigured: !!a.rc_signing_secret,
    },
  });
  const requireApp = (c: Context) => appById.get(c.req.param("appId") ?? "") as AppRow | undefined;

  app.get("/api/portfolio", (c) => c.json(metrics.portfolio(rangeOf(days(c)))));

  app.get("/api/apps", (c) => c.json((db.prepare("SELECT * FROM apps ORDER BY created_at").all() as AppRow[]).map(publicApp)));

  app.post("/api/apps", async (c) => {
    const body = z.object({ name: z.string().trim().min(1).max(80) }).safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "Name is required" }, 400);
    const row: AppRow = {
      id: shortId(),
      name: body.data.name,
      public_key: token("pk_"),
      rc_webhook_auth: token("rcw_", 24),
      rc_signing_secret: null,
      created_at: Date.now(),
    };
    db.prepare(
      "INSERT INTO apps (id, name, public_key, rc_webhook_auth, rc_signing_secret, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(row.id, row.name, row.public_key, row.rc_webhook_auth, row.rc_signing_secret, row.created_at);
    return c.json(publicApp(row), 201);
  });

  app.get("/api/apps/:appId", (c) => {
    const a = requireApp(c);
    return a ? c.json(publicApp(a)) : c.json({ error: "not found" }, 404);
  });

  app.patch("/api/apps/:appId", async (c) => {
    const a = requireApp(c);
    if (!a) return c.json({ error: "not found" }, 404);
    const body = z
      .object({ name: z.string().trim().min(1).max(80).optional(), rcSigningSecret: z.string().max(200).nullable().optional() })
      .safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "Invalid data" }, 400);
    if (body.data.name) db.prepare("UPDATE apps SET name = ? WHERE id = ?").run(body.data.name, a.id);
    if (body.data.rcSigningSecret !== undefined)
      db.prepare("UPDATE apps SET rc_signing_secret = ? WHERE id = ?").run(body.data.rcSigningSecret || null, a.id);
    return c.json(publicApp(appById.get(a.id) as AppRow));
  });

  app.post("/api/apps/:appId/rotate-key", (c) => {
    const a = requireApp(c);
    if (!a) return c.json({ error: "not found" }, 404);
    db.prepare("UPDATE apps SET public_key = ? WHERE id = ?").run(token("pk_"), a.id);
    return c.json(publicApp(appById.get(a.id) as AppRow));
  });

  app.delete("/api/apps/:appId", (c) => {
    const a = requireApp(c);
    if (!a) return c.json({ error: "not found" }, 404);
    db.prepare("DELETE FROM apps WHERE id = ?").run(a.id);
    return c.body(null, 204);
  });

  const scoped = (path: string, handler: (c: Context, a: AppRow) => Response | Promise<Response>) =>
    app.get(`/api/apps/:appId/${path}`, (c) => {
      const a = requireApp(c);
      return a ? handler(c, a) : c.json({ error: "not found" }, 404);
    });

  scoped("experiments", (c, a) => {
    const name = c.req.query("key"),
      goal = c.req.query("goal");
    if (!name || !goal) return c.json({ error: "Specify a flag and a conversion event" }, 400);
    return c.json(experiment(db, a.id, name, goal, rangeOf(days(c))));
  });
  scoped("sdk-health", (c,a)=>c.json(health.list(a.id)));
  scoped("live", (c, a) =>
    c.json(
      db
        .prepare(
          "SELECT id,received_at,kind,name,platform,app_version,props FROM events WHERE app_id=? ORDER BY received_at DESC,rowid DESC LIMIT 50",
        )
        .all(a.id),
    ),
  );

  app.put("/api/apps/:appId/maps", bodyLimit({ maxSize: 25_000_000 }), async (c) => {
    const a = requireApp(c);
    if (!a) return c.json({ error: "not found" }, 404);
    const schema = z.object({
      release: z.string().min(1),
      platform: z.string().min(1),
      file: z.string().regex(/^[^/]+$/),
      map: z.object({
        version: z.literal(3),
        sources: z.array(z.string()),
        names: z.array(z.string()).default([]),
        mappings: z.string(),
        sourceRoot: z.string().optional(),
      }),
    });
    const result = schema.safeParse(await c.req.json().catch(() => null));
    if (!result.success) return c.json({ error: "A flat v3 source map is required" }, 400);
    const { release, platform, file, map } = result.data;
    db.prepare("INSERT OR REPLACE INTO source_maps VALUES (?,?,?,?,?)").run(a.id, release, platform, file, JSON.stringify(map));
    return c.body(null, 204);
  });

  scoped("overview", (c, a) => c.json(metrics.overview(a.id, rangeOf(days(c)))));
  scoped("events", (c, a) => {
    const r = rangeOf(days(c));
    return c.json({ track: metrics.topEvents(a.id, r, "track", 100), screen: metrics.topEvents(a.id, r, "screen", 100) });
  });
  scoped("events/:name", (c, a) =>
    c.json(metrics.eventDetail(a.id, c.req.param("name") ?? "", rangeOf(days(c)), c.req.query("prop"))),
  );
  scoped("retention", (c, a) => c.json(metrics.retention(a.id, Math.min(Math.max(Number(c.req.query("weeks") ?? 8), 2), 26))));
  scoped("payer-alerts", (c, a) => {
    const r = rangeOf(days(c));
    return c.json(
      db
        .prepare(
          `SELECT i.id,i.type,count(distinct e.user_key) users FROM errors e
      JOIN issues i ON e.issue_id=i.id WHERE e.app_id=? AND e.ts BETWEEN ? AND ? AND i.status IN ('open','regressed')
      AND e.user_key IN (SELECT user_key FROM revenue_events WHERE app_id=? AND price_usd>0
        AND coalesce(environment,'PRODUCTION')='PRODUCTION')
      GROUP BY i.id ORDER BY users DESC LIMIT 5`,
        )
        .all(a.id, r.from, r.to, a.id),
    );
  });
  scoped("issues", (c, a) => c.json(metrics.issues(a.id, rangeOf(days(c)), c.req.query("status"))));
  scoped("issues/:issueId", (c, a) => {
    const detail = metrics.issueDetail(a.id, c.req.param("issueId") ?? "", rangeOf(days(c)));
    return detail ? c.json(detail) : c.json({ error: "not found" }, 404);
  });
  scoped("performance", (c, a) => c.json(metrics.performance(a.id, rangeOf(days(c)))));
  scoped("revenue", (c, a) => c.json(metrics.revenue(a.id, rangeOf(days(c)), c.req.query("sandbox") === "1")));
  app.delete("/api/apps/:appId/users/:userKey", async (c) => {
    const a = requireApp(c),
      key = c.req.param("userKey");
    if (!a) return c.json({ error: "not found" }, 404);
    const confirmation = await c.req.json<{ confirm?: string }>().catch(() => null);
    if (!key || confirmation?.confirm !== key) return c.json({ error: "Confirm the user ID" }, 400);
    eraseUser(db, a.id, key);
    return c.body(null, 204);
  });
  scoped("users/:userKey", (c, a) => c.json(metrics.userTimeline(a.id, c.req.param("userKey") ?? "")));
  scoped("feedback", (c, a) => {
    const status = c.req.query("status");
    const rows = db
      .prepare(
        `SELECT id, kind, message, email, screenshot IS NOT NULL has_screenshot, user_key, session_id, platform, app_version, metadata, status, created_at
         FROM feedback WHERE app_id = ? ${status ? "AND status = ?" : ""} ORDER BY created_at DESC LIMIT 200`,
      )
      .all(...(status ? [a.id, status] : [a.id])) as Record<string, any>[];
    return c.json(rows.map((r) => ({ ...r, metadata: parse(r.metadata) })));
  });
  scoped("feedback/:id/screenshot", (c, a) => {
    const row = db.prepare("SELECT screenshot FROM feedback WHERE app_id = ? AND id = ?").get(a.id, c.req.param("id") ?? "") as
      { screenshot: string | null } | undefined;
    if (!row?.screenshot) return c.json({ error: "not found" }, 404);
    const m = /^data:([^;]+);base64,(.*)$/s.exec(row.screenshot);
    const bytes = Buffer.from(m ? (m[2] as string) : row.screenshot, "base64");
    return c.body(bytes, 200, { "content-type": m?.[1] ?? "image/png", "cache-control": "private, max-age=3600" });
  });
  scoped("flags", (c, a) => c.json(loadFlags(a.id)));

  app.post("/api/apps/:appId/funnel", async (c) => {
    const a = requireApp(c);
    if (!a) return c.json({ error: "not found" }, 404);
    const body = z
      .object({
        steps: z.array(z.string().min(1).max(120)).min(2).max(10),
        days: z.number().default(30),
        windowHours: z
          .number()
          .min(1)
          .max(24 * 90)
          .default(24),
      })
      .safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "Choose between 2 and 10 funnel steps" }, 400);
    return c.json(metrics.funnel(a.id, body.data.steps, rangeOf(body.data.days), body.data.windowHours * 3_600_000));
  });

  app.patch("/api/apps/:appId/issues/:issueId", async (c) => {
    const body = z.object({ status: z.enum(["open", "resolved", "ignored"]) }).safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "Invalid status" }, 400);
    const res = db
      .prepare("UPDATE issues SET status = ? WHERE app_id = ? AND id = ?")
      .run(body.data.status, c.req.param("appId"), c.req.param("issueId"));
    return res.changes ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
  });

  app.patch("/api/apps/:appId/feedback/:id", async (c) => {
    const body = z.object({ status: z.enum(["new", "planned", "done", "dismissed"]) }).safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "Invalid status" }, 400);
    const res = db
      .prepare("UPDATE feedback SET status = ? WHERE app_id = ? AND id = ?")
      .run(body.data.status, c.req.param("appId"), c.req.param("id"));
    return res.changes ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
  });

  app.put("/api/apps/:appId/flags/:key", async (c) => {
    const a = requireApp(c);
    if (!a) return c.json({ error: "not found" }, 404);
    const key = c.req.param("key");
    if (!/^[a-zA-Z0-9_.:-]{1,80}$/.test(key)) return c.json({ error: "Invalid key (letters, numbers, _ . : -)" }, 400);
    const parsed = flagSchema.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid flag" }, 400);
    const f = parsed.data;
    db.prepare(
      `INSERT INTO flags (app_id, key, type, default_value, enabled, rules, rollout, description, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id, key) DO UPDATE SET type = excluded.type, default_value = excluded.default_value, enabled = excluded.enabled,
         rules = excluded.rules, rollout = excluded.rollout, description = excluded.description, updated_at = excluded.updated_at`,
    ).run(
      a.id,
      key,
      f.type,
      JSON.stringify(f.defaultValue),
      f.enabled ? 1 : 0,
      JSON.stringify(f.rules),
      json(f.rollout),
      f.description ?? null,
      Date.now(),
    );
    return c.json({ key, ...f });
  });

  app.delete("/api/apps/:appId/flags/:key", (c) => {
    db.prepare("DELETE FROM flags WHERE app_id = ? AND key = ?").run(c.req.param("appId"), c.req.param("key"));
    return c.body(null, 204);
  });

  app.get("/health", (c) => c.json({ ok: true }));
  return app;
};
