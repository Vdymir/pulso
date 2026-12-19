import { sdkHealth } from "./health.ts";
import { gunzipSync } from "node:zlib";
import { Data, Effect, Layer } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { z } from "zod";
import { type DB, json as toJson, parse } from "./db.ts";
import { evaluateAll, type FlagDef, flagSchema } from "./flags.ts";
import { batchSchema, createIngest, feedbackSchema } from "./ingest.ts";
import { eraseUser } from "./erase.ts";
import { experiment } from "./experiment.ts";
import { createMetrics, rangeOf, type Row } from "./metrics.ts";
import { createRevenueCat, verifyAuthorization, verifySignature } from "./revenuecat.ts";
import { safeEqual, shortId, token } from "./util.ts";

export interface Config {
  adminToken: string;
  /** Public server URL, used to show the RevenueCat webhook URL. */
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

type Response = HttpServerResponse.HttpServerResponse;
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "*";

class BodyTooLarge extends Data.TaggedError("BodyTooLarge") {}

/** Per-request helpers shared by every handler. */
interface Ctx {
  readonly path: string;
  query(name: string): string | undefined;
  header(name: string): string | undefined;
  param(name: string): string;
  /** Raw body bytes, failing with BodyTooLarge above the route limit. */
  readonly bytes: Effect.Effect<Uint8Array, BodyTooLarge>;
  readonly text: Effect.Effect<string, BodyTooLarge>;
  /** JSON body, or undefined when it is missing or malformed. SDKs send text/plain to avoid CORS preflights. */
  readonly body: Effect.Effect<unknown, BodyTooLarge>;
}

type Handler = (c: Ctx) => Response | Effect.Effect<Response, BodyTooLarge>;

const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status });
const noContent = () => HttpServerResponse.empty({ status: 204 });

const corsHeaders = { "access-control-allow-origin": "*" };

export const createApp = (db: DB, config: Config) => {
  const health = sdkHealth(db);
  const ingest = createIngest(db);
  const metrics = createMetrics(db);
  const rc = createRevenueCat(db);
  const routes: HttpRouter.Route<never, never>[] = [];

  const appByKey = db.prepare("SELECT * FROM apps WHERE public_key = ?");
  const appById = db.prepare("SELECT * FROM apps WHERE id = ?");
  const flagRows = db.prepare("SELECT * FROM flags WHERE app_id = ? ORDER BY key");

  const loadFlags = (appId: string): FlagDef[] =>
    (flagRows.all(appId) as Row[]).map((f) => ({
      key: f.key,
      type: f.type,
      defaultValue: parse(f.default_value) as FlagDef["defaultValue"],
      enabled: f.enabled === 1,
      description: f.description ?? undefined,
      rules: parse(f.rules) ?? [],
      rollout: parse(f.rollout),
    }));

  const authorized = (header: string | undefined) => {
    const given = header?.startsWith("Bearer ") ? header.slice(7) : "";
    return !!given && safeEqual(given, config.adminToken);
  };

  /**
   * Register a route. Admin routes (/api) require the bearer token, SDK routes (/v1) allow any
   * origin, and `limit` caps the body size in bytes.
   */
  const add = (
    method: Method,
    path: HttpRouter.PathInput,
    handler: Handler,
    options: { limit?: number; tooLarge?: () => Response } = {},
  ) => {
    const { limit = 10_000_000, tooLarge = () => json({ error: "payload too large" }, 413) } = options;
    const run = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const url = new URL(request.url, "http://localhost");
      const header = (name: string) => request.headers[name.toLowerCase()];
      if (url.pathname.startsWith("/api/") && !authorized(header("authorization"))) return json({ error: "unauthorized" }, 401);
      if (Number(header("content-length") ?? 0) > limit) return tooLarge();
      const bytes = request.arrayBuffer.pipe(
        Effect.map((buffer) => new Uint8Array(buffer)),
        Effect.orElseSucceed(() => new Uint8Array()),
        Effect.filterOrFail(
          (data) => data.byteLength <= limit,
          () => new BodyTooLarge(),
        ),
        Effect.cached,
      );
      const read = yield* bytes;
      const text = read.pipe(Effect.map((data) => new TextDecoder().decode(data)));
      const ctx: Ctx = {
        path: url.pathname,
        query: (name) => url.searchParams.get(name) ?? undefined,
        header,
        param: (name) => params[name] ?? "",
        bytes: read,
        text,
        body: text.pipe(
          Effect.map((raw) => {
            try {
              return JSON.parse(raw) as unknown;
            } catch {
              return undefined;
            }
          }),
        ),
      };
      const result = handler(ctx);
      return HttpServerResponse.isHttpServerResponse(result) ? result : yield* result;
    }).pipe(Effect.catchTag("BodyTooLarge", () => Effect.succeed(tooLarge())));
    routes.push(
      HttpRouter.route(method, path, path.startsWith("/v1/") ? Effect.map(run, HttpServerResponse.setHeaders(corsHeaders)) : run),
    );
  };
  const get = (path: HttpRouter.PathInput, handler: Handler) => add("GET", path, handler);
  const post = (path: HttpRouter.PathInput, handler: Handler, options?: Parameters<typeof add>[3]) =>
    add("POST", path, handler, options);

  // ───────── Public SDK API (/v1) ─────────

  add("OPTIONS", "/v1/*", (c) =>
    HttpServerResponse.empty({
      status: 204,
      headers: {
        ...corsHeaders,
        "access-control-allow-methods": "POST,OPTIONS",
        "access-control-max-age": "86400",
        ...(c.header("access-control-request-headers")
          ? { "access-control-allow-headers": c.header("access-control-request-headers") as string }
          : {}),
        vary: "Access-Control-Request-Headers",
      },
    }),
  );

  const sdkApp = (c: Ctx): AppRow | null => {
    const key = c.query("key") ?? c.header("x-pulso-key");
    return key ? ((appByKey.get(key) as AppRow | undefined) ?? null) : null;
  };

  post(
    "/v1/ingest",
    (c) =>
      Effect.gen(function* () {
        const a = sdkApp(c);
        if (!a) return json({ error: "invalid key" }, 401);
        const start = performance.now();
        let body: unknown;
        if (c.query("gzip") === "1") {
          const raw = yield* c.bytes;
          try {
            body = JSON.parse(gunzipSync(raw, { maxOutputLength: 1_000_000 }).toString());
          } catch {
            return json({ error: "invalid gzip batch" }, 400);
          }
        } else body = yield* c.body;
        const parsed = batchSchema.safeParse(body);
        if (!parsed.success) return json({ error: "invalid batch" }, 400);
        // Invalid events are dropped one by one and the rest is accepted (200) without another round trip.
        const counts = ingest.ingestEvents(a.id, parsed.data.device, parsed.data.events);
        health.record(a.id, body, parsed.data.events, counts.accepted, counts.rejected, start);
        return json(counts);
      }),
    { limit: 1_000_000 },
  );

  post("/v1/flags", (c) =>
    Effect.gen(function* () {
      const a = sdkApp(c);
      if (!a) return json({ error: "invalid key" }, 401);
      const body = (yield* c.body) as { context?: Record<string, unknown>; etag?: unknown } | undefined;
      const context: Record<string, string> = {};
      for (const [k, v] of Object.entries(body?.context ?? {})) if (typeof v === "string") context[k] = v.slice(0, 200);
      const result = evaluateAll(loadFlags(a.id), context);
      if (body?.etag === result.etag) return json({ notModified: true });
      return json(result);
    }),
  );

  post(
    "/v1/feedback",
    (c) =>
      Effect.gen(function* () {
        const a = sdkApp(c);
        if (!a) return json({ message: "invalid key" }, 401);
        const parsed = feedbackSchema.safeParse(yield* c.body);
        if (!parsed.success) return json({ message: parsed.error.issues[0]?.message ?? "Invalid feedback" }, 422);
        return json(ingest.ingestFeedback(a.id, parsed.data));
      }),
    { tooLarge: () => json({ message: "Screenshot is too large" }, 413) },
  );

  // ───────── RevenueCat ─────────

  post("/v1/integrations/revenuecat/:appId", (c) =>
    Effect.gen(function* () {
      const a = appById.get(c.param("appId")) as AppRow | undefined;
      if (!a) return json({ error: "unknown app" }, 404);
      if (!verifyAuthorization(a.rc_webhook_auth, c.header("authorization"))) return json({ error: "unauthorized" }, 401);
      const raw = yield* c.text;
      if (a.rc_signing_secret && !verifySignature(a.rc_signing_secret, raw, c.header("x-revenuecat-webhook-signature"))) {
        return json({ error: "invalid signature" }, 401);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        return json({ error: "invalid json" }, 400);
      }
      return json({ ok: true, ...rc.store(a.id, payload) });
    }),
  );

  // ───────── Dashboard API (/api, requires ADMIN_TOKEN) ─────────

  const days = (c: Ctx) => Number(c.query("days") ?? 30);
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
  const requireApp = (c: Ctx) => appById.get(c.param("appId")) as AppRow | undefined;

  get("/api/portfolio", (c) => json(metrics.portfolio(rangeOf(days(c)))));

  get("/api/apps", () => json((db.prepare("SELECT * FROM apps ORDER BY created_at").all() as AppRow[]).map(publicApp)));

  add("POST", "/api/apps", (c) =>
    Effect.gen(function* () {
      const body = z.object({ name: z.string().trim().min(1).max(80) }).safeParse(yield* c.body);
      if (!body.success) return json({ error: "Name is required" }, 400);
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
      return json(publicApp(row), 201);
    }),
  );

  get("/api/apps/:appId", (c) => {
    const a = requireApp(c);
    return a ? json(publicApp(a)) : json({ error: "not found" }, 404);
  });

  add("PATCH", "/api/apps/:appId", (c) =>
    Effect.gen(function* () {
      const a = requireApp(c);
      if (!a) return json({ error: "not found" }, 404);
      const body = z
        .object({ name: z.string().trim().min(1).max(80).optional(), rcSigningSecret: z.string().max(200).nullable().optional() })
        .safeParse(yield* c.body);
      if (!body.success) return json({ error: "Invalid data" }, 400);
      if (body.data.name) db.prepare("UPDATE apps SET name = ? WHERE id = ?").run(body.data.name, a.id);
      if (body.data.rcSigningSecret !== undefined)
        db.prepare("UPDATE apps SET rc_signing_secret = ? WHERE id = ?").run(body.data.rcSigningSecret || null, a.id);
      return json(publicApp(appById.get(a.id) as AppRow));
    }),
  );

  add("POST", "/api/apps/:appId/rotate-key", (c) => {
    const a = requireApp(c);
    if (!a) return json({ error: "not found" }, 404);
    db.prepare("UPDATE apps SET public_key = ? WHERE id = ?").run(token("pk_"), a.id);
    return json(publicApp(appById.get(a.id) as AppRow));
  });

  add("DELETE", "/api/apps/:appId", (c) => {
    const a = requireApp(c);
    if (!a) return json({ error: "not found" }, 404);
    db.prepare("DELETE FROM apps WHERE id = ?").run(a.id);
    return noContent();
  });

  const scoped = (path: string, handler: (c: Ctx, a: AppRow) => Response | Effect.Effect<Response, BodyTooLarge>) =>
    get(`/api/apps/:appId/${path}`, (c) => {
      const a = requireApp(c);
      return a ? handler(c, a) : json({ error: "not found" }, 404);
    });

  scoped("experiments", (c, a) => {
    const name = c.query("key"),
      goal = c.query("goal");
    if (!name || !goal) return json({ error: "Specify a flag and a conversion event" }, 400);
    return json(experiment(db, a.id, name, goal, rangeOf(days(c))));
  });
  scoped("sdk-health", (c, a) => json(health.list(a.id)));
  scoped("live", (c, a) =>
    json(
      db
        .prepare(
          "SELECT id,received_at,kind,name,platform,app_version,props FROM events WHERE app_id=? ORDER BY received_at DESC,rowid DESC LIMIT 50",
        )
        .all(a.id),
    ),
  );

  add(
    "PUT",
    "/api/apps/:appId/maps",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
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
        const result = schema.safeParse((yield* c.body) ?? null);
        if (!result.success) return json({ error: "A flat v3 source map is required" }, 400);
        const { release, platform, file, map } = result.data;
        db.prepare("INSERT OR REPLACE INTO source_maps VALUES (?,?,?,?,?)").run(
          a.id,
          release,
          platform,
          file,
          JSON.stringify(map),
        );
        return noContent();
      }),
    { limit: 25_000_000 },
  );

  scoped("overview", (c, a) => json(metrics.overview(a.id, rangeOf(days(c)))));
  scoped("events", (c, a) => {
    const r = rangeOf(days(c));
    return json({ track: metrics.topEvents(a.id, r, "track", 100), screen: metrics.topEvents(a.id, r, "screen", 100) });
  });
  scoped("events/:name", (c, a) => json(metrics.eventDetail(a.id, c.param("name") ?? "", rangeOf(days(c)), c.query("prop"))));
  scoped("retention", (c, a) => json(metrics.retention(a.id, Math.min(Math.max(Number(c.query("weeks") ?? 8), 2), 26))));
  scoped("payer-alerts", (c, a) => {
    const r = rangeOf(days(c));
    return json(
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
  scoped("issues", (c, a) => json(metrics.issues(a.id, rangeOf(days(c)), c.query("status"))));
  scoped("issues/:issueId", (c, a) => {
    const detail = metrics.issueDetail(a.id, c.param("issueId") ?? "", rangeOf(days(c)));
    return detail ? json(detail) : json({ error: "not found" }, 404);
  });
  scoped("performance", (c, a) => json(metrics.performance(a.id, rangeOf(days(c)))));
  scoped("revenue", (c, a) => json(metrics.revenue(a.id, rangeOf(days(c)), c.query("sandbox") === "1")));
  add("DELETE", "/api/apps/:appId/users/:userKey", (c) =>
    Effect.gen(function* () {
      const a = requireApp(c),
        key = c.param("userKey");
      if (!a) return json({ error: "not found" }, 404);
      const confirmation = (yield* c.body) as { confirm?: string } | undefined;
      if (!key || confirmation?.confirm !== key) return json({ error: "Confirm the user ID" }, 400);
      eraseUser(db, a.id, key);
      return noContent();
    }),
  );
  scoped("users/:userKey", (c, a) => json(metrics.userTimeline(a.id, c.param("userKey") ?? "")));
  scoped("feedback", (c, a) => {
    const status = c.query("status");
    const rows = db
      .prepare(
        `SELECT id, kind, message, email, screenshot IS NOT NULL has_screenshot, user_key, session_id, platform, app_version, metadata, status, created_at
         FROM feedback WHERE app_id = ? ${status ? "AND status = ?" : ""} ORDER BY created_at DESC LIMIT 200`,
      )
      .all(...(status ? [a.id, status] : [a.id])) as Row[];
    return json(rows.map((r) => ({ ...r, metadata: parse(r.metadata) })));
  });
  scoped("feedback/:id/screenshot", (c, a) => {
    const row = db.prepare("SELECT screenshot FROM feedback WHERE app_id = ? AND id = ?").get(a.id, c.param("id") ?? "") as
      { screenshot: string | null } | undefined;
    if (!row?.screenshot) return json({ error: "not found" }, 404);
    const m = /^data:([^;]+);base64,(.*)$/s.exec(row.screenshot);
    const bytes = Buffer.from(m ? (m[2] as string) : row.screenshot, "base64");
    return HttpServerResponse.uint8Array(bytes, {
      contentType: m?.[1] ?? "image/png",
      headers: { "cache-control": "private, max-age=3600" },
    });
  });
  scoped("flags", (c, a) => json(loadFlags(a.id)));

  add("POST", "/api/apps/:appId/funnel", (c) =>
    Effect.gen(function* () {
      const a = requireApp(c);
      if (!a) return json({ error: "not found" }, 404);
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
        .safeParse(yield* c.body);
      if (!body.success) return json({ error: "Choose between 2 and 10 funnel steps" }, 400);
      return json(metrics.funnel(a.id, body.data.steps, rangeOf(body.data.days), body.data.windowHours * 3_600_000));
    }),
  );

  add("PATCH", "/api/apps/:appId/issues/:issueId", (c) =>
    Effect.gen(function* () {
      const body = z.object({ status: z.enum(["open", "resolved", "ignored"]) }).safeParse(yield* c.body);
      if (!body.success) return json({ error: "Invalid status" }, 400);
      const res = db
        .prepare("UPDATE issues SET status = ? WHERE app_id = ? AND id = ?")
        .run(body.data.status, c.param("appId"), c.param("issueId"));
      return res.changes ? json({ ok: true }) : json({ error: "not found" }, 404);
    }),
  );

  add("PATCH", "/api/apps/:appId/feedback/:id", (c) =>
    Effect.gen(function* () {
      const body = z.object({ status: z.enum(["new", "planned", "done", "dismissed"]) }).safeParse(yield* c.body);
      if (!body.success) return json({ error: "Invalid status" }, 400);
      const res = db
        .prepare("UPDATE feedback SET status = ? WHERE app_id = ? AND id = ?")
        .run(body.data.status, c.param("appId"), c.param("id"));
      return res.changes ? json({ ok: true }) : json({ error: "not found" }, 404);
    }),
  );

  add("PUT", "/api/apps/:appId/flags/:key", (c) =>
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
        JSON.stringify(f.defaultValue),
        f.enabled ? 1 : 0,
        JSON.stringify(f.rules),
        toJson(f.rollout),
        f.description ?? null,
        Date.now(),
      );
      return json({ key, ...f });
    }),
  );

  add("DELETE", "/api/apps/:appId/flags/:key", (c) => {
    db.prepare("DELETE FROM flags WHERE app_id = ? AND key = ?").run(c.param("appId"), c.param("key"));
    return noContent();
  });

  get("/health", () => json({ ok: true }));
  add("*", "/api/*", () => json({ error: "not found" }, 404));

  /** Route layer, to be served with HttpRouter.serve. */
  const layer = HttpRouter.addAll(routes);
  const web = HttpRouter.toWebHandler(layer.pipe(Layer.provide(HttpServer.layerServices)), { disableLogger: true });
  /** Fetch-style entry point. Relative URLs resolve against http://localhost. */
  const request = (input: string | URL | Request, init?: RequestInit) =>
    web.handler(input instanceof Request ? input : new Request(new URL(String(input), "http://localhost").href, init));
  return { layer, fetch: web.handler, request, dispose: web.dispose };
};
