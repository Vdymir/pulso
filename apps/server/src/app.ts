import { incidents } from "./incidents.ts";
import { sdkHealth } from "./health.ts";
import { gunzipSync } from "node:zlib";
import { Data, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { z } from "zod";
import {
  canAccessApp,
  createAccess,
  createLimiter,
  describePrincipal,
  passwordSchema,
  type Permission,
  type Principal,
  ROLES,
  SESSION_COOKIE,
  SESSION_MAX_MS,
  TOKEN_SCOPES,
} from "./access.ts";
import { createAlerts, type Destination, type Fetch, ruleSchema } from "./alerts.ts";
import { cohortSchema, createCohorts, definitionSchema, MAX_COHORTS, validCursor } from "./cohorts.ts";
import { type AuditActor, createAudit, pseudonym } from "./audit.ts";
import type { BackupStatus } from "./backup.ts";
import { type DB, json as toJson, parse } from "./db.ts";
import { evaluateAll, type FlagDef, flagSchema } from "./flags.ts";
import { batchSchema, createIngest, feedbackSchema } from "./ingest.ts";
import { eraseUser } from "./erase.ts";
import { sessionTimelines } from "./session-timeline.ts";
import { experiment } from "./experiment.ts";
import {
  createExperiments,
  experimentSchema,
  type ExperimentInput,
  MAX_EXPERIMENTS,
  type SavedExperiment,
} from "./experiments.ts";
import { breakdownSchema, createExplore, funnelSchema, pathsSchema } from "./explore.ts";
import { createDigests, digestSchema, MAX_DIGESTS_PER_APP } from "./digests.ts";
import { createMetrics, rangeOf, type Row } from "./metrics.ts";
import { createLtv, ltvQuerySchema, MAX_DAYS as MAX_LTV_DAYS } from "./ltv.ts";
import {
  ATTRIBUTION_MODELS,
  CAMPAIGN_FIELDS,
  attribution,
  campaignConversion,
  conversionQuery,
  windowDaysParam,
  type AttributionModel,
  type CampaignField,
} from "./attribution.ts";
import { createSymbolicator, isDsym, parseElf, parseMachO, parseR8, type Toolchain } from "./native.ts";
import { createPrivacy, privacySchema } from "./privacy.ts";
import { createReleaseHealth } from "./release-health.ts";
import {
  createReports,
  definitionSchema as reportDefinitionSchema,
  MAX_REPORTS_PER_APP,
  reportSchema,
  reportUpdateSchema,
} from "./reports.ts";
import { securityChecks } from "./security.ts";
import {
  createSurveys,
  MAX_SURVEYS,
  parseCursor,
  type Survey,
  surveyResponseSchema,
  surveySchema,
  surveysRequestSchema,
} from "./surveys.ts";
import { createSystem } from "./system.ts";
import { createIngestLimits, ingestLimitSchema } from "./ingest-limits.ts";
import type { HeavyRequest, HeavyResponse, QueryRunner } from "./queries.ts";
import { createRevenueCat, verifyAuthorization, verifySignature } from "./revenuecat.ts";
import { createTrackingPlan, PLAN_CHECK_LIMIT, planCheckSchema } from "./tracking-plan.ts";
import { nowMillis, shortId, token } from "./util.ts";

export interface Config {
  adminToken: string;
  /** Public server URL, used to show the RevenueCat webhook URL and to mark session cookies Secure over HTTPS. */
  publicUrl: string;
  /** Clock for sessions, invites and tokens. Injected by tests. */
  now?: () => number;
  /** Where ADMIN_TOKEN came from, for the Security Center. */
  adminTokenSource?: "env" | "file" | "temporary";
  /**
   * Behind one reverse proxy that appends to X-Forwarded-For, take the client address from its last entry.
   * Leave it off when clients reach Pulso directly: they could forge the header.
   */
  trustProxy?: boolean;
  /** Outbound alert destinations from PULSO_ALERT_DESTINATIONS. Only their ID, name and type reach the API. */
  alertDestinations?: readonly Destination[];
  /** HTTP client for outbound alerts. Injected by tests so nothing is really sent. */
  alertFetch?: Fetch;
  /** Native symbolication tools (see native.ts resolveToolchain). Without them native stacks stay as sent. */
  toolchain?: Toolchain;
  /** Private directory for the debug files the tools read (PULSO_SYMBOL_CACHE_DIR). Defaults to a temporary one. */
  symbolCacheDir?: string;
  /** State of the scheduled backups, for the Security Center. Without it they count as off. */
  backupStatus?: () => BackupStatus;
  /** Events per minute for apps without their own limit (PULSO_INGEST_LIMIT). Null or missing means no limit. */
  ingestLimit?: number | null;
  /** Runs heavy routes on other threads (see queries.ts). Without it they run here, as in tests. */
  queries?: QueryRunner;
  /** Set in query workers, whose connection cannot write. */
  readOnly?: boolean;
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
  /** Who is calling /api. Null on public routes. */
  readonly principal: Principal | null;
  /** Client address for rate limits and the audit log, when the platform knows it. */
  readonly remote: string | undefined;
  /** What the audit entry of this request records. Handlers fill in details, or the target and app of new things. */
  readonly audit: { details: Record<string, unknown>; target?: string; appId?: string };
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

/**
 * Who may call a route: a permission, any signed-in principal ("session"), or anyone ("public").
 * Dashboard routes default to "read" for GET and "write" for every other method.
 */
type Guard = Permission | "session" | "public";

/** Header the dashboard sends on state-changing requests. Cross-site forms cannot set it. */
const CSRF_HEADER = "x-requested-with";
const CSRF_VALUE = "pulso";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const createApp = (db: DB, config: Config) => {
  const health = sdkHealth(db);
  const privacy = createPrivacy(db, config.now);
  const now = config.now ?? nowMillis;
  const audit = createAudit(db, now);
  const alerts = createAlerts(db, {
    destinations: config.alertDestinations ?? [],
    publicUrl: config.publicUrl,
    audit,
    now,
    ...(config.alertFetch ? { fetch: config.alertFetch } : {}),
    ...(config.readOnly ? { readOnly: true } : {}),
  });
  const ingest = createIngest(db, { scrubberFor: privacy.scrubberFor, onIssue: alerts.onIssue });
  const limits = createIngestLimits(db, { serverDefault: config.ingestLimit ?? null, now });
  const metrics = createMetrics(db);
  const digests = createDigests(db, { alerts, metrics, now });
  const explore = createExplore(db);
  const symbols = createSymbolicator(db, {
    toolchain: config.toolchain ?? { retrace: null, symbolizer: null, swiftDemangle: null },
    ...(config.symbolCacheDir ? { cacheDir: config.symbolCacheDir } : {}),
    now,
  });
  const releaseHealth = createReleaseHealth(db);
  const cohorts = createCohorts(db, now);
  const ltv = createLtv(db, now);
  const rc = createRevenueCat(db);
  const reports = createReports(db, { now });
  const experiments = createExperiments(db, {
    now,
    flag: (appId, key) => loadFlags(appId).find((f) => f.key === key) ?? null,
  });
  const surveys = createSurveys(db, { now });
  const trackingPlan = createTrackingPlan(db, { now });
  const access = createAccess(db, config.adminToken, now);
  const system = createSystem(db, now);
  const accountLimit = createLimiter(5, 15 * 60_000, now);
  const clientLimit = createLimiter(30, 15 * 60_000, now);
  const routes: HttpRouter.Route<never, never>[] = [];
  /** Handlers a query worker can run, by method and registered path. */
  const heavyHandlers = new Map<string, Handler>();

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

  /**
   * Resolves the caller of an /api route. A bearer header (ADMIN_TOKEN or an API token) wins over the
   * session cookie; a cookie alone must come with the CSRF header on state-changing requests.
   */
  const authenticate = (
    method: string,
    header: (name: string) => string | undefined,
    cookies: Readonly<Record<string, string>>,
  ): Principal | Response => {
    const authorization = header("authorization");
    if (authorization !== undefined) {
      const given = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
      return (given && access.fromBearer(given)) || json({ error: "unauthorized" }, 401);
    }
    const cookie = cookies[SESSION_COOKIE];
    const principal = cookie ? access.fromSession(cookie) : null;
    if (!principal) return json({ error: "unauthorized" }, 401);
    if (!["GET", "HEAD"].includes(method) && header(CSRF_HEADER) !== CSRF_VALUE) return json({ error: "forbidden" }, 403);
    return principal;
  };

  const createContext = (request: {
    url: URL;
    params: Readonly<Record<string, string | undefined>>;
    principal: Principal | null;
    remote: string | undefined;
    header: Ctx["header"];
    bytes: Ctx["bytes"];
  }): Ctx => {
    const { url, params, principal, remote, header, bytes } = request;
    const text = bytes.pipe(Effect.map((data) => new TextDecoder().decode(data)));
    return {
      path: url.pathname,
      principal,
      remote,
      audit: { details: {} },
      query: (name) => url.searchParams.get(name) ?? undefined,
      header,
      param: (name) => params[name] ?? "",
      bytes,
      text,
      body: text.pipe(Effect.flatMap((raw) => decodeJson(raw).pipe(Effect.orElseSucceed(() => undefined)))),
    };
  };

  /**
   * Register a route. Admin routes (/api) require a principal with the route's permission and access to
   * its `:appId`, SDK routes (/v1) allow any origin, and `limit` caps the body size in bytes.
   */
  const add = (
    method: Method,
    path: HttpRouter.PathInput,
    handler: Handler,
    options: {
      limit?: number;
      tooLarge?: () => Response;
      /** Checked before the body is read. A response ends the request. */
      admit?: (query: URLSearchParams, header: (name: string) => string | undefined) => Response | null;
      guard?: Guard;
      /** Audit action recorded when the request succeeds, such as "flag.update". */
      audit?: string;
      /**
       * Reads enough rows to delay other requests, so it runs in a query worker. The handler may only read the
       * database, and gets no headers, client address or audit details.
       */
      heavy?: boolean;
    } = {},
  ) => {
    const { limit = 10_000_000, tooLarge = () => json({ error: "payload too large" }, 413) } = options;
    const guard: Guard = options.guard ?? (method === "GET" ? "read" : "write");
    if (options.heavy) heavyHandlers.set(`${method} ${path}`, handler);
    const run = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const url = new URL(request.url, "http://localhost");
      const header = (name: string) => request.headers[name.toLowerCase()];
      let principal: Principal | null = null;
      const forwarded = config.trustProxy ? header("x-forwarded-for")?.split(",").at(-1)?.trim() : undefined;
      const remote = forwarded || Option.getOrUndefined(request.remoteAddress);
      const denied = (reason: "permission" | "app", p: Principal) => {
        audit.record({
          action: "access.denied",
          actor: p,
          appId: params.appId ?? null,
          details: { method, route: String(path), reason, ...(reason === "permission" ? { needs: guard } : {}) },
          client: remote,
        });
      };
      if (url.pathname.startsWith("/api/")) {
        if (guard === "public") {
          // Public routes set cookies, so they need the CSRF header too.
          if (method !== "GET" && header(CSRF_HEADER) !== CSRF_VALUE) return json({ error: "forbidden" }, 403);
        } else {
          const result = authenticate(request.method, header, request.cookies);
          if (HttpServerResponse.isHttpServerResponse(result)) return result;
          principal = result;
          if (guard !== "session" && !principal.permissions.has(guard)) {
            denied("permission", principal);
            return json({ error: "forbidden" }, 403);
          }
          // An app outside the principal's reach looks the same as an app that does not exist.
          if (params.appId !== undefined && !canAccessApp(principal, params.appId)) {
            denied("app", principal);
            return json({ error: "not found" }, 404);
          }
        }
      }
      const refused = options.admit?.(url.searchParams, header);
      if (refused) return refused;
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
      const ctx = createContext({ url, params, principal, remote, header, bytes: read });
      const { queries } = config;
      const result =
        options.heavy && queries
          ? read.pipe(
              Effect.flatMap((body) =>
                Effect.promise((signal) => queries.run({ method, route: path, url: url.href, params, principal, body }, signal)),
              ),
              Effect.map(({ status, headers, body }) => HttpServerResponse.uint8Array(body, { status, headers })),
            )
          : handler(ctx);
      const response = HttpServerResponse.isHttpServerResponse(result) ? result : yield* result;
      if (options.audit && principal && response.status < 400) {
        // End-user IDs are pseudonymised; other path parameters name Pulso objects, never secrets.
        const target =
          ctx.audit.target ??
          (params.userKey !== undefined
            ? pseudonym(params.userKey)
            : (params.memberId ?? params.tokenId ?? params.key ?? params.issueId ?? params.id ?? null));
        audit.record({
          action: options.audit,
          actor: principal,
          appId: ctx.audit.appId ?? params.appId ?? null,
          target,
          details: ctx.audit.details,
          client: remote,
        });
      }
      return response;
    }).pipe(Effect.catchTag("BodyTooLarge", () => Effect.succeed(tooLarge())));
    routes.push(
      HttpRouter.route(method, path, path.startsWith("/v1/") ? Effect.map(run, HttpServerResponse.setHeaders(corsHeaders)) : run),
    );
  };
  const get = (path: HttpRouter.PathInput, handler: Handler, options?: Parameters<typeof add>[3]) =>
    add("GET", path, handler, options);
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

  /**
   * Answers 429 while an app is over its ingest limit. Only on routes that store data: flags and survey
   * definitions keep working, because an app must not change its behavior when its analytics are throttled.
   */
  const underLimit = (query: URLSearchParams, header: (name: string) => string | undefined): Response | null => {
    const key = query.get("key") ?? header("x-pulso-key");
    const a = key ? (appByKey.get(key) as AppRow | undefined) : undefined;
    const wait = a ? limits.retryAfter(a.id) : null;
    return wait === null
      ? null
      : json({ error: "rate limit exceeded" }, 429).pipe(
          HttpServerResponse.setHeaders({ "retry-after": String(wait), "access-control-expose-headers": "Retry-After" }),
        );
  };
  /** Feedback counts as one event plus one per 20 KB, about the largest event, because of its screenshots. */
  const feedbackCost = (bytes: number) => 1 + Math.floor(bytes / 20_000);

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
          const decoded = yield* Effect.try(() => gunzipSync(raw, { maxOutputLength: 1_000_000 }).toString()).pipe(
            Effect.flatMap(decodeJson),
            Effect.option,
          );
          if (Option.isNone(decoded)) {
            limits.charge(a.id, 1);
            return json({ error: "invalid gzip batch" }, 400);
          }
          body = decoded.value;
        } else body = yield* c.body;
        const parsed = batchSchema.safeParse(body);
        if (!parsed.success) {
          limits.charge(a.id, 1);
          return json({ error: "invalid batch" }, 400);
        }
        limits.charge(a.id, parsed.data.events.length);
        // Invalid events are dropped one by one and the rest is accepted (200) without another round trip.
        const { accepted, rejected, droppedProps } = ingest.ingestEvents(a.id, parsed.data.device, parsed.data.events);
        health.record(a.id, body, parsed.data.events, accepted, rejected, start, droppedProps);
        return json({ accepted, rejected });
      }),
    { limit: 1_000_000, admit: underLimit },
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
        limits.charge(a.id, feedbackCost((yield* c.bytes).byteLength));
        const parsed = feedbackSchema.safeParse(yield* c.body);
        if (!parsed.success) return json({ message: parsed.error.issues[0]?.message ?? "Invalid feedback" }, 422);
        return json(ingest.ingestFeedback(a.id, parsed.data));
      }),
    { admit: underLimit, tooLarge: () => json({ message: "Screenshot is too large" }, 413) },
  );

  // ───────── Headless surveys (see surveys.ts and docs/surveys.md) ─────────

  /** The first validation problem of a client request, as "answers.q1: …". */
  const firstIssue = (error: z.ZodError) => {
    const issue = error.issues[0];
    return issue ? `${issue.path.join(".")}${issue.path.length ? ": " : ""}${issue.message}` : undefined;
  };

  post(
    "/v1/surveys",
    (c) =>
      Effect.gen(function* () {
        const a = sdkApp(c);
        if (!a) return json({ error: "invalid key" }, 401);
        const parsed = surveysRequestSchema.safeParse(yield* c.body);
        if (!parsed.success) return json({ error: "Invalid request", detail: firstIssue(parsed.error) }, 422);
        return json({ surveys: surveys.eligible(a.id, parsed.data) });
      }),
    { limit: 10_000 },
  );

  post(
    "/v1/surveys/responses",
    (c) =>
      Effect.gen(function* () {
        const a = sdkApp(c);
        if (!a) return json({ error: "invalid key" }, 401);
        limits.charge(a.id, 1);
        const parsed = surveyResponseSchema.safeParse(yield* c.body);
        if (!parsed.success) return json({ error: "Invalid survey response", detail: firstIssue(parsed.error) }, 422);
        const outcome = surveys.record(a.id, parsed.data);
        if ("error" in outcome) return json({ error: "unknown survey" }, 404);
        if ("problem" in outcome) return json({ error: "Invalid answers", detail: outcome.problem }, 422);
        return json(outcome);
      }),
    { limit: 100_000, admit: underLimit },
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
      const payload = yield* Effect.option(decodeJson(raw));
      if (Option.isNone(payload)) return json({ error: "invalid json" }, 400);
      return json({ ok: true, ...rc.store(a.id, payload.value) });
    }),
  );

  // ───────── Sign-in and sessions (/api/auth) ─────────

  const secureCookies = (c: Ctx) => config.publicUrl.startsWith("https:") || c.header("x-forwarded-proto") === "https";
  const sessionCookie = (c: Ctx, value: string, maxAgeMs: number) =>
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secureCookies(c) ? "; Secure" : ""}`;
  const noStore = { "cache-control": "no-store" };
  const signedIn = (c: Ctx, principal: Principal, secret: string) =>
    json(describePrincipal(principal)).pipe(
      HttpServerResponse.setHeaders({ ...noStore, "set-cookie": sessionCookie(c, secret, SESSION_MAX_MS) }),
    );
  /** Rejects a sign-in attempt while the account or the client address has too many recent failures. */
  const throttled = (keys: string[]) => {
    const wait = Math.max(...keys.map((k) => (k.startsWith("client:") ? clientLimit : accountLimit).blockedFor(k)));
    return wait > 0
      ? json({ error: "Too many attempts. Try again later." }, 429).pipe(
          HttpServerResponse.setHeader("retry-after", String(Math.ceil(wait / 1000))),
        )
      : null;
  };
  const failed = (keys: string[]) => {
    for (const k of keys) (k.startsWith("client:") ? clientLimit : accountLimit).fail(k);
  };
  /** The owner as recorded when signing in to the dashboard (a session, not bearer use). */
  const ownerSession: AuditActor = { kind: "owner", id: "owner", name: "Owner", sessionHash: "session" };

  post(
    "/api/auth/login",
    (c) =>
      Effect.gen(function* () {
        const body = z
          .union([
            z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().min(1).max(256) }),
            z.object({ token: z.string().trim().min(1).max(500) }),
          ])
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Enter your email and password" }, 400);
        const client = `client:${c.remote ?? "unknown"}`;
        if ("token" in body.data) {
          const keys = [client, "owner"];
          const blocked = throttled(keys);
          if (blocked) return blocked;
          // Only ADMIN_TOKEN opens a dashboard session; API tokens stay bearer-only.
          const principal = body.data.token.startsWith("pat_") ? null : access.fromBearer(body.data.token, false);
          if (!principal) {
            failed(keys);
            audit.record({ action: "auth.login_failed", actor: null, details: { method: "token" }, client: c.remote });
            return json({ error: "Invalid credentials" }, 401);
          }
          accountLimit.reset("owner");
          const secret = access.openSession(null);
          audit.record({ action: "auth.login", actor: ownerSession, details: { method: "token" }, client: c.remote });
          return signedIn(c, access.ownerPrincipal(), secret);
        }
        const { email, password } = body.data;
        const keys = [client, `email:${email}`];
        const blocked = throttled(keys);
        if (blocked) return blocked;
        const member = yield* Effect.promise(() => access.verifyPassword(email, password));
        if (!member) {
          failed(keys);
          audit.record({
            action: "auth.login_failed",
            actor: null,
            target: email,
            details: { method: "password" },
            client: c.remote,
          });
          return json({ error: "Invalid credentials" }, 401);
        }
        accountLimit.reset(`email:${email}`);
        const secret = access.openSession(member.id);
        const principal = access.memberPrincipal(member, "session");
        audit.record({ action: "auth.login", actor: principal, details: { method: "password" }, client: c.remote });
        return signedIn(c, principal, secret);
      }),
    { guard: "public", limit: 10_000 },
  );

  post(
    "/api/auth/logout",
    (c) => {
      if (c.principal?.sessionHash) access.closeSession(c.principal.sessionHash);
      return noContent().pipe(HttpServerResponse.setHeaders({ ...noStore, "set-cookie": sessionCookie(c, "", 0) }));
    },
    { guard: "session", audit: "auth.logout" },
  );

  get("/api/auth/me", (c) => json(describePrincipal(c.principal as Principal)).pipe(HttpServerResponse.setHeaders(noStore)), {
    guard: "session",
  });

  const inviteBody = z.object({ token: z.string().trim().min(1).max(200) });
  post(
    "/api/auth/invite",
    (c) =>
      Effect.gen(function* () {
        const body = inviteBody.safeParse(yield* c.body);
        const member = body.success ? access.memberByInvite(body.data.token) : null;
        if (!member) return json({ error: "This invitation is invalid or has expired" }, 404);
        return json({ email: member.email, name: member.name }).pipe(HttpServerResponse.setHeaders(noStore));
      }),
    { guard: "public", limit: 10_000 },
  );

  post(
    "/api/auth/accept",
    (c) =>
      Effect.gen(function* () {
        const body = inviteBody.extend({ password: passwordSchema }).safeParse(yield* c.body);
        if (!body.success) {
          const issue = body.error.issues.find((i) => i.path[0] === "password");
          return json({ error: issue?.message ?? "This invitation is invalid or has expired" }, 400);
        }
        const member = yield* Effect.promise(() => access.acceptInvite(body.data.token, body.data.password));
        if (!member) return json({ error: "This invitation is invalid or has expired" }, 404);
        const secret = access.openSession(member.id);
        const principal = access.memberPrincipal(member, "session");
        audit.record({ action: "auth.invite_accepted", actor: principal, target: member.id, client: c.remote });
        return signedIn(c, principal, secret);
      }),
    { guard: "public", limit: 10_000 },
  );

  // ───────── Members and API tokens (/api/access, admins only) ─────────

  const knownApps = (ids: string[]) => ids.every((id) => appById.get(id) !== undefined);
  /** Members cannot lock themselves out: another admin or the owner changes their access. */
  const isSelf = (c: Ctx) => c.principal?.kind === "member" && c.principal.id === c.param("memberId");
  const selfChange = () => json({ error: "You cannot change your own access" }, 409);
  const appIdList = z.array(z.string().min(1).max(100)).max(500).nullable();

  get("/api/access/members", () => json(access.listMembers()), { guard: "admin" });

  add(
    "POST",
    "/api/access/members",
    (c) =>
      Effect.gen(function* () {
        const body = z
          .object({
            email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
            name: z.string().trim().min(1).max(80),
            role: z.enum(ROLES),
            appIds: appIdList.default(null),
          })
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Enter a name, a valid email and a role" }, 400);
        if (body.data.appIds && !knownApps(body.data.appIds)) return json({ error: "Unknown app" }, 400);
        if (db.prepare("SELECT 1 FROM members WHERE email = ?").get(body.data.email))
          return json({ error: "That email already has access" }, 409);
        const created = access.createMember(body.data);
        c.audit.target = created.member.id;
        c.audit.details = { email: body.data.email, role: body.data.role, appIds: body.data.appIds };
        return json(created, 201);
      }),
    { guard: "admin", audit: "member.invite" },
  );

  add(
    "PATCH",
    "/api/access/members/:memberId",
    (c) =>
      Effect.gen(function* () {
        const body = z
          .object({
            name: z.string().trim().min(1).max(80).optional(),
            role: z.enum(ROLES).optional(),
            appIds: appIdList.optional(),
          })
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid data" }, 400);
        if (body.data.appIds && !knownApps(body.data.appIds)) return json({ error: "Unknown app" }, 400);
        if (isSelf(c) && (body.data.role !== undefined || body.data.appIds !== undefined)) return selfChange();
        const member = access.updateMember(c.param("memberId"), body.data);
        c.audit.details = { ...body.data, email: member?.email };
        return member ? json(member) : json({ error: "not found" }, 404);
      }),
    { guard: "admin", audit: "member.update" },
  );

  add(
    "POST",
    "/api/access/members/:memberId/invite",
    (c) => {
      if (isSelf(c)) return selfChange();
      const result = access.resetMember(c.param("memberId"));
      c.audit.details = { email: result?.member.email };
      return result ? json(result) : json({ error: "not found" }, 404);
    },
    { guard: "admin", audit: "member.reset" },
  );

  add(
    "DELETE",
    "/api/access/members/:memberId",
    (c) => {
      if (isSelf(c)) return selfChange();
      c.audit.details = { email: access.findMember(c.param("memberId"))?.email };
      if (!access.deleteMember(c.param("memberId"))) return json({ error: "not found" }, 404);
      // Nobody else can open a removed member's private reports, so they go with the member.
      c.audit.details.privateReports = reports.dropPrivate(c.param("memberId"));
      return noContent();
    },
    { guard: "admin", audit: "member.remove" },
  );

  get("/api/access/tokens", () => json(access.listTokens()), { guard: "admin" });

  add(
    "POST",
    "/api/access/tokens",
    (c) =>
      Effect.gen(function* () {
        const body = z
          .object({
            name: z.string().trim().min(1).max(80),
            scopes: z.array(z.enum(TOKEN_SCOPES)).min(1),
            appIds: appIdList.default(null),
            expiresInDays: z.number().int().min(1).max(3650).nullable().default(90),
          })
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Enter a name and at least one scope" }, 400);
        if (body.data.appIds && !knownApps(body.data.appIds)) return json({ error: "Unknown app" }, 400);
        const principal = c.principal as Principal;
        const created = access.createToken({ ...body.data, createdBy: principal.email ?? principal.id });
        c.audit.target = created.token.id;
        c.audit.details = {
          name: body.data.name,
          scopes: created.token.scopes,
          appIds: body.data.appIds,
          expiresAt: created.token.expiresAt,
        };
        return json(created, 201);
      }),
    { guard: "admin", audit: "token.create" },
  );

  add(
    "DELETE",
    "/api/access/tokens/:tokenId",
    (c) => {
      const name = access.listTokens().find((t) => t.id === c.param("tokenId"))?.name;
      c.audit.details = { name };
      return access.revokeToken(c.param("tokenId")) ? noContent() : json({ error: "not found" }, 404);
    },
    { guard: "admin", audit: "token.revoke" },
  );

  // ───────── Dashboard API (/api, requires a signed-in principal) ─────────

  const days = (c: Ctx) => Number(c.query("days") ?? 30);
  /** App settings. The RevenueCat webhook secret is only shown to principals that can manage apps. */
  const publicApp = (a: AppRow, principal: Principal | null) => ({
    id: a.id,
    name: a.name,
    publicKey: a.public_key,
    createdAt: a.created_at,
    revenueCat: {
      webhookUrl: `${config.publicUrl.replace(/\/+$/, "")}/v1/integrations/revenuecat/${a.id}`,
      authorizationHeader: principal?.permissions.has("manage") ? a.rc_webhook_auth : null,
      signingSecretConfigured: !!a.rc_signing_secret,
    },
  });
  const requireApp = (c: Ctx) => appById.get(c.param("appId")) as AppRow | undefined;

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
        const body = z.object({ name: z.string().trim().min(1).max(80) }).safeParse(yield* c.body);
        if (!body.success) return json({ error: "Name is required" }, 400);
        const row: AppRow = {
          id: shortId(),
          name: body.data.name,
          public_key: token("pk_"),
          rc_webhook_auth: token("rcw_", 24),
          rc_signing_secret: null,
          created_at: now(),
        };
        db.prepare(
          "INSERT INTO apps (id, name, public_key, rc_webhook_auth, rc_signing_secret, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(row.id, row.name, row.public_key, row.rc_webhook_auth, row.rc_signing_secret, row.created_at);
        c.audit.target = row.id;
        c.audit.appId = row.id;
        c.audit.details = { name: row.name };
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
          })
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid data" }, 400);
        if (body.data.name) db.prepare("UPDATE apps SET name = ? WHERE id = ?").run(body.data.name, a.id);
        if (body.data.rcSigningSecret !== undefined)
          db.prepare("UPDATE apps SET rc_signing_secret = ? WHERE id = ?").run(body.data.rcSigningSecret || null, a.id);
        // Record that the signing secret changed, never its value.
        c.audit.details = {
          ...(body.data.name ? { name: body.data.name } : {}),
          ...(body.data.rcSigningSecret !== undefined ? { signingSecret: body.data.rcSigningSecret ? "set" : "removed" } : {}),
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
    (c) => {
      const a = requireApp(c);
      if (!a) return json({ error: "not found" }, 404);
      db.prepare("DELETE FROM apps WHERE id = ?").run(a.id);
      c.audit.details = { name: a.name };
      return noContent();
    },
    { guard: "manage", audit: "app.delete" },
  );

  type AppHandler = (c: Ctx, a: AppRow) => Response | Effect.Effect<Response, BodyTooLarge>;
  const scoped = (path: string, handler: AppHandler, options?: Parameters<typeof add>[3]) =>
    get(
      `/api/apps/:appId/${path}`,
      (c) => {
        const a = requireApp(c);
        return a ? handler(c, a) : json({ error: "not found" }, 404);
      },
      options,
    );
  /** A `scoped` route over events, sessions, errors or purchases, answered by a query worker. */
  const report = (path: string, handler: AppHandler) => scoped(path, handler, { heavy: true });

  report("experiments", (c, a) => {
    const name = c.query("key"),
      goal = c.query("goal");
    if (!name || !goal) return json({ error: "Specify a flag and a conversion event" }, 400);
    // Optional run boundaries: epoch milliseconds or ISO 8601 dates.
    const instant = (value: string | undefined) => {
      if (!value) return undefined;
      const ms = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
      return Number.isFinite(ms) ? ms : null;
    };
    const start = instant(c.query("start")),
      end = instant(c.query("end")),
      windowHours = c.query("windowHours") ? Number(c.query("windowHours")) : undefined;
    if (start === null || end === null || (start !== undefined && end !== undefined && start >= end))
      return json({ error: "The run start must be a date before the run end" }, 400);
    if (windowHours !== undefined && !(windowHours > 0 && windowHours <= 24 * 365))
      return json({ error: "The conversion window must be more than 0 and at most 8760 hours" }, 400);
    return json(
      experiment(db, a.id, name, goal, rangeOf(days(c)), {
        start,
        end,
        windowMs: windowHours === undefined ? undefined : windowHours * 3_600_000,
        control: c.query("control") || undefined,
      }),
    );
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
        db.prepare("INSERT OR REPLACE INTO source_maps VALUES (?,?,?,?,?)").run(a.id, release, platform, file, toJson(map));
        c.audit.details = { release, platform, file };
        return noContent();
      }),
    { limit: 25_000_000, guard: "sourcemaps", audit: "sourcemap.upload" },
  );

  // ───────── Native debug files ─────────

  scoped("debug-files", (_c, a) => json({ files: symbols.list(a.id), toolchain: symbols.toolchain }));

  // Debug files come from CI with the sourcemaps scope, like JavaScript source maps.
  const debugName = z.string().trim().min(1).max(200);
  const buildPart = z.string().trim().min(1).max(80);

  add(
    "PUT",
    "/api/apps/:appId/debug-files/r8",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const release = buildPart.safeParse(c.query("release"));
        const build = buildPart.safeParse(c.query("build"));
        if (!release.success || !build.success)
          return json({ error: "release and build must name the exact app version and build number" }, 400);
        const bytes = yield* c.bytes;
        const mapping = parseR8(new TextDecoder().decode(bytes));
        if (!mapping) return json({ error: "An R8 or ProGuard mapping file is required" }, 400);
        const id = symbols.save(a.id, {
          kind: "r8",
          name: debugName.safeParse(c.query("name")).data ?? "mapping.txt",
          release: release.data,
          build: build.data,
          mapId: mapping.mapId,
          payload: bytes,
        });
        c.audit.details = { kind: "r8", release: release.data, build: build.data };
        c.audit.target = id;
        return json({ files: [{ id, kind: "r8", release: release.data, build: build.data, mapId: mapping.mapId }] });
      }),
    { limit: 200_000_000, guard: "sourcemaps", audit: "debugfile.upload" },
  );

  add(
    "PUT",
    "/api/apps/:appId/debug-files/dsym",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const slices = parseMachO(yield* c.bytes);
        if (slices.length === 0 || !slices.every(isDsym))
          return json({ error: "A DWARF file from a .dSYM bundle (Contents/Resources/DWARF) is required" }, 400);
        const name = debugName.safeParse(c.query("name")).data ?? "dSYM";
        // Each architecture slice has its own UUID, so it is stored and matched on its own.
        const files = slices.map((slice) => ({
          id: symbols.save(a.id, {
            kind: "dsym",
            name,
            uuid: slice.uuid,
            arch: slice.arch,
            textVmaddr: slice.textVmaddr,
            payload: slice.bytes,
          }),
          kind: "dsym",
          uuid: slice.uuid,
          arch: slice.arch,
        }));
        c.audit.details = { kind: "dsym", name, uuids: files.map((f) => f.uuid) };
        return json({ files });
      }),
    { limit: 500_000_000, guard: "sourcemaps", audit: "debugfile.upload" },
  );

  add(
    "PUT",
    "/api/apps/:appId/debug-files/elf",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const bytes = yield* c.bytes;
        const file = parseElf(bytes);
        if (!file)
          return json(
            { error: "An ELF file with a GNU build ID is required: an unstripped .so library or a Flutter .symbols file" },
            400,
          );
        const name = debugName.safeParse(c.query("name")).data ?? "library.so";
        const id = symbols.save(a.id, { kind: "elf", name, uuid: file.buildId, arch: file.arch, payload: bytes });
        c.audit.details = { kind: "elf", name, buildId: file.buildId };
        c.audit.target = id;
        return json({ files: [{ id, kind: "elf", buildId: file.buildId, arch: file.arch, debugInfo: file.debugInfo }] });
      }),
    { limit: 500_000_000, guard: "sourcemaps", audit: "debugfile.upload" },
  );

  add(
    "DELETE",
    "/api/apps/:appId/debug-files/:id",
    (c) => {
      const a = requireApp(c);
      if (!a) return json({ error: "not found" }, 404);
      const removed = symbols.remove(a.id, c.param("id"));
      if (!removed) return json({ error: "not found" }, 404);
      c.audit.details = Object.fromEntries(Object.entries(removed).filter(([, v]) => v !== null));
      return noContent();
    },
    { guard: "sourcemaps", audit: "debugfile.delete" },
  );

  report("overview", (c, a) => json(metrics.overview(a.id, rangeOf(days(c)))));
  report("events", (c, a) => {
    const r = rangeOf(days(c));
    return json({ track: metrics.topEvents(a.id, r, "track", 100), screen: metrics.topEvents(a.id, r, "screen", 100) });
  });
  report("events/:name", (c, a) => json(metrics.eventDetail(a.id, c.param("name") ?? "", rangeOf(days(c)), c.query("prop"))));
  report("retention", (c, a) => json(metrics.retention(a.id, Math.min(Math.max(Number(c.query("weeks") ?? 8), 2), 26))));
  report("payer-alerts", (c, a) => json(metrics.payerAlerts(a.id, rangeOf(days(c)))));
  report("issues", (c, a) => json(metrics.issues(a.id, rangeOf(days(c)), c.query("status"))));
  scoped("issues/:issueId", (c, a) =>
    Effect.gen(function* () {
      const detail = metrics.issueDetail(a.id, c.param("issueId") ?? "", rangeOf(days(c)));
      if (!detail) return json({ error: "not found" }, 404);
      const latest = detail.latest as (Row & { rawStack: string | null; tags: Record<string, unknown> | null }) | null;
      if (!latest) return json(detail);
      // Native stacks are resolved with the platform toolchain; the original stays in rawStack.
      const native = yield* Effect.promise(() =>
        symbols.symbolicate(a.id, {
          id: String(latest.id),
          stack: latest.rawStack,
          platform: latest.platform ?? null,
          app_version: latest.app_version ?? null,
          tags: latest.tags,
        }),
      );
      return json({
        ...detail,
        latest: { ...latest, stack: native?.stack ?? latest.stack, symbolication: native && { ...native, stack: undefined } },
      });
    }),
  );
  report("performance", (c, a) => json(metrics.performance(a.id, rangeOf(days(c)))));
  report("attribution", (c, a) => {
    const model = c.query("model") ?? "first_user",
      by = c.query("by") ?? "source",
      goal = c.query("goal") || undefined;
    if (!(ATTRIBUTION_MODELS as readonly string[]).includes(model))
      return json({ error: "The model must be first_user or session" }, 400);
    if (!(CAMPAIGN_FIELDS as readonly string[]).includes(by))
      return json({ error: "Group by source, medium, campaign, term or content" }, 400);
    if (goal !== undefined && goal.length > 120) return json({ error: "The goal event name is too long" }, 400);
    const windowDays = windowDaysParam.safeParse(c.query("windowDays"));
    if (!windowDays.success) return json({ error: windowDays.error.issues[0]?.message ?? "Invalid window" }, 400);
    return json(
      attribution(db, a.id, rangeOf(days(c)), {
        model: model as AttributionModel,
        by: by as CampaignField,
        goal,
        windowDays: windowDays.data,
      }),
    );
  });
  report("attribution/conversion", (c, a) => {
    const query = conversionQuery.safeParse({
      model: c.query("model"),
      goal: c.query("goal"),
      windowDays: c.query("windowDays"),
    });
    if (!query.success) return json({ error: query.error.issues[0]?.message ?? "Invalid conversion report" }, 400);
    return json(campaignConversion(db, a.id, rangeOf(days(c)), query.data));
  });
  report("traces", (c, a) =>
    json(metrics.traces(a.id, rangeOf(days(c)), { name: c.query("name") || undefined, slow: c.query("sort") === "slow" })),
  );
  scoped("traces/:traceId", (c, a) => {
    const traceId = c.param("traceId") ?? "";
    const result = /^[0-9a-f]{32}$/.test(traceId) ? metrics.trace(a.id, traceId) : null;
    return result ? json(result) : json({ error: "not found" }, 404);
  });
  report("release-health", (c, a) => json(releaseHealth(a.id, rangeOf(days(c)))));
  report("revenue", (c, a) => json(metrics.revenue(a.id, rangeOf(days(c)), c.query("sandbox") === "1")));
  add(
    "DELETE",
    "/api/apps/:appId/users/:userKey",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c),
          key = c.param("userKey");
        if (!a) return json({ error: "not found" }, 404);
        const confirmation = (yield* c.body) as { confirm?: string } | undefined;
        if (!key || confirmation?.confirm !== key) return json({ error: "Confirm the user ID" }, 400);
        eraseUser(db, a.id, key);
        return noContent();
      }),
    { guard: "manage", audit: "user.erase" },
  );
  report("users/:userKey", (c, a) => json(metrics.userTimeline(a.id, c.param("userKey") ?? "")));
  const sessions = sessionTimelines(db);
  // Session drill-down, scoped to the user's own rows. Pages forward with ?afterTs=&afterKey= from `next`.
  report("users/:userKey/sessions", (c, a) =>
    json(sessions.list(a.id, c.param("userKey") ?? "", c.query("limit") ? Number(c.query("limit")) : undefined)),
  );
  report("users/:userKey/sessions/:sessionId", (c, a) => {
    const afterTs = c.query("afterTs"),
      afterKey = c.query("afterKey");
    if ((afterTs === undefined) !== (afterKey === undefined) || (afterTs !== undefined && !/^\d+$/.test(afterTs)))
      return json({ error: "afterTs and afterKey go together" }, 400);
    const detail = sessions.detail(a.id, c.param("userKey") ?? "", c.param("sessionId") ?? "", {
      limit: c.query("limit") ? Number(c.query("limit")) : undefined,
      after: afterTs !== undefined && afterKey !== undefined ? { ts: Number(afterTs), key: afterKey } : undefined,
    });
    return detail ? json(detail) : json({ error: "not found" }, 404);
  });
  // Access and portability requests: everything stored about one user, as a JSON download.
  get(
    "/api/apps/:appId/users/:userKey/export",
    (c) => {
      const a = requireApp(c);
      if (!a) return json({ error: "not found" }, 404);
      const user = c.param("userKey");
      const name = `pulso-${a.id}-${user.replace(/[^\w.-]+/g, "_").slice(0, 80)}.json`;
      return json(privacy.exportUser(a.id, user)).pipe(
        HttpServerResponse.setHeaders({ "cache-control": "no-store", "content-disposition": `attachment; filename="${name}"` }),
      );
    },
    { guard: "manage", audit: "user.export", heavy: true },
  );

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

  // Computing a funnel or a path only reads data, even though the definition travels in a POST body.
  const explorePost = <S extends z.ZodType>(
    path: string,
    schema: S,
    invalid: (issue: z.core.$ZodIssue | undefined) => string,
    handler: (a: AppRow, input: z.output<S>) => unknown,
  ) =>
    add(
      "POST",
      `/api/apps/:appId/${path}`,
      (c) =>
        Effect.gen(function* () {
          const a = requireApp(c);
          if (!a) return json({ error: "not found" }, 404);
          const body = schema.safeParse(yield* c.body);
          if (!body.success) return json({ error: invalid(body.error.issues[0]) }, 400);
          return json(handler(a, body.data));
        }),
      { guard: "read", heavy: true },
    );
  // Options added with open funnels, step filters and breakdowns get their own message; the rest keep the original one.
  const funnelError = (issue: z.core.$ZodIssue | undefined) =>
    issue && (issue.path.includes("where") || issue.path[0] === "mode" || issue.path[0] === "by")
      ? "Invalid funnel definition"
      : "Choose between 2 and 10 funnel steps";
  explorePost("funnel", funnelSchema, funnelError, (a, input) => explore.funnel(a.id, input, rangeOf(input.days)));
  explorePost("funnel/breakdown", breakdownSchema, funnelError, (a, input) =>
    explore.funnelBreakdown(a.id, input, rangeOf(input.days), input.by),
  );
  explorePost(
    "paths",
    pathsSchema,
    () => "Invalid path definition",
    (a, input) => explore.paths(a.id, input, rangeOf(input.days)),
  );

  add(
    "PATCH",
    "/api/apps/:appId/issues/:issueId",
    (c) =>
      Effect.gen(function* () {
        const body = z.object({ status: z.enum(["open", "resolved", "ignored"]) }).safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid status" }, 400);
        const res = db
          .prepare("UPDATE issues SET status = ? WHERE app_id = ? AND id = ?")
          .run(body.data.status, c.param("appId"), c.param("issueId"));
        c.audit.details = { status: body.data.status };
        return res.changes ? json({ ok: true }) : json({ error: "not found" }, 404);
      }),
    { audit: "issue.update" },
  );

  add(
    "PATCH",
    "/api/apps/:appId/feedback/:id",
    (c) =>
      Effect.gen(function* () {
        const body = z.object({ status: z.enum(["new", "planned", "done", "dismissed"]) }).safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid status" }, 400);
        const res = db
          .prepare("UPDATE feedback SET status = ? WHERE app_id = ? AND id = ?")
          .run(body.data.status, c.param("appId"), c.param("id"));
        c.audit.details = { status: body.data.status };
        return res.changes ? json({ ok: true }) : json({ error: "not found" }, 404);
      }),
    { audit: "feedback.update" },
  );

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

  // ───────── Saved reports ─────────
  // Customizable dashboards. Reading and running them needs read access to the app, saving needs write, and
  // private reports are only visible to whoever created them. See apps/server/src/reports.ts.

  const reportError = (error: "not found" | "forbidden" | "conflict" | "owner only") =>
    error === "conflict"
      ? json({ error: "This report changed since you opened it" }, 409)
      : error === "owner only"
        ? json({ error: "Only the owner can change who sees a report" }, 403)
        : error === "forbidden"
          ? json({ error: "forbidden" }, 403)
          : json({ error: "not found" }, 404);
  const reportAudit = (r: { name: string; visibility: string; definition: { widgets: readonly unknown[] } }) => ({
    name: r.name,
    visibility: r.visibility,
    widgets: r.definition.widgets.length,
  });
  /**
   * The first validation problem, as "definition.conditions.0.value: value is required", for API clients. A bad
   * record key reports why the key was rejected rather than zod's generic "Invalid key in record".
   */
  const issueOf = (error: z.ZodError) => {
    const issue = error.issues[0];
    if (!issue) return undefined;
    const message = (issue.code === "invalid_key" ? issue.issues[0]?.message : undefined) ?? issue.message;
    return `${issue.path.join(".")}${issue.path.length ? ": " : ""}${message}`;
  };
  const invalidReport = (issues: readonly { message: string }[]) =>
    json({ error: "Invalid report", detail: issues[0]?.message ?? null }, 400);

  scoped("reports", (c, a) => json({ reports: reports.list(a.id, c.principal as Principal) }));
  report("reports/options", (_c, a) => json(reports.suggestions(a.id)));
  scoped("reports/:reportId", (c, a) => {
    const report = reports.get(a.id, c.param("reportId"), c.principal as Principal);
    return report ? json(report) : json({ error: "not found" }, 404);
  });
  report("reports/:reportId/data", (c, a) => {
    const report = reports.get(a.id, c.param("reportId"), c.principal as Principal);
    return report ? json(reports.run(a.id, report.definition)) : json({ error: "not found" }, 404);
  });

  // Running an unsaved draft only reads data, even though the definition travels in a POST body.
  add(
    "POST",
    "/api/apps/:appId/reports/preview",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const parsed = reportDefinitionSchema.safeParse(yield* c.body);
        if (!parsed.success) return invalidReport(parsed.error.issues);
        return json(reports.run(a.id, parsed.data));
      }),
    { guard: "read", limit: 32_000, heavy: true },
  );

  // Comparing a tracking plan with stored events only reads data, even though the plan travels in a POST body.
  add(
    "POST",
    "/api/apps/:appId/plan-check",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const parsed = planCheckSchema.safeParse(yield* c.body);
        if (!parsed.success) return json({ error: "Invalid tracking plan", detail: issueOf(parsed.error) ?? null }, 400);
        return json(trackingPlan.check(a.id, parsed.data));
      }),
    { guard: "read", limit: PLAN_CHECK_LIMIT },
  );

  add(
    "POST",
    "/api/apps/:appId/reports",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const parsed = reportSchema.safeParse(yield* c.body);
        if (!parsed.success) return invalidReport(parsed.error.issues);
        if (reports.count(a.id) >= MAX_REPORTS_PER_APP) return json({ error: "This app has too many reports" }, 409);
        const report = reports.create(a.id, parsed.data, c.principal as Principal);
        c.audit.target = report.id;
        c.audit.details = reportAudit(report);
        return json(report, 201);
      }),
    { guard: "write", audit: "report.create", limit: 32_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/reports/:reportId",
    (c) =>
      Effect.gen(function* () {
        const parsed = reportUpdateSchema.safeParse(yield* c.body);
        if (!parsed.success) return invalidReport(parsed.error.issues);
        const outcome = reports.update(c.param("appId"), c.param("reportId"), parsed.data, c.principal as Principal);
        if ("error" in outcome) return reportError(outcome.error);
        c.audit.target = outcome.report.id;
        c.audit.details = { ...reportAudit(outcome.report), revision: outcome.report.revision };
        return json(outcome.report);
      }),
    { guard: "write", audit: "report.update", limit: 32_000 },
  );

  add(
    "DELETE",
    "/api/apps/:appId/reports/:reportId",
    (c) => {
      const outcome = reports.remove(c.param("appId"), c.param("reportId"), c.principal as Principal);
      if ("error" in outcome) return reportError(outcome.error);
      c.audit.target = outcome.report.id;
      c.audit.details = { name: outcome.report.name, visibility: outcome.report.visibility };
      return noContent();
    },
    { guard: "write", audit: "report.delete" },
  );

  // ───────── Outbound alerts ─────────
  // Rules are per app; destinations come from the server configuration and are only referenced by ID.

  get("/api/alerts/destinations", () => json(alerts.destinations));
  scoped("alerts", (c, a) =>
    json({
      destinations: alerts.destinations,
      rules: alerts.listRules(a.id),
      deliveries: alerts.listDeliveries(a.id, c.query("locale") === "es" ? "es" : "en"),
      digests: digests.list(a.id),
    }),
  );

  const readRule = (c: Ctx) =>
    Effect.gen(function* () {
      const parsed = ruleSchema.safeParse(yield* c.body);
      if (!parsed.success) return json({ error: "Invalid alert rule" }, 400);
      const unknown = alerts.unknownDestination(parsed.data.destinations);
      if (unknown !== null) return json({ error: "Unknown destination" }, 400);
      return parsed.data;
    });
  const ruleAudit = (rule: { kind: string; name: string; destinations: readonly string[]; enabled: boolean }) => ({
    kind: rule.kind,
    name: rule.name,
    destinations: rule.destinations,
    enabled: rule.enabled,
  });

  add(
    "POST",
    "/api/apps/:appId/alerts",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const input = yield* readRule(c);
        if (HttpServerResponse.isHttpServerResponse(input)) return input;
        const rule = alerts.saveRule(a.id, input);
        c.audit.target = rule.id;
        c.audit.details = ruleAudit(rule);
        return json(rule, 201);
      }),
    { guard: "manage", audit: "alert.create", limit: 10_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/alerts/:ruleId",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a || !alerts.getRule(a.id, c.param("ruleId"))) return json({ error: "not found" }, 404);
        const input = yield* readRule(c);
        if (HttpServerResponse.isHttpServerResponse(input)) return input;
        const rule = alerts.saveRule(a.id, input, c.param("ruleId"));
        c.audit.target = rule.id;
        c.audit.details = ruleAudit(rule);
        return json(rule);
      }),
    { guard: "manage", audit: "alert.update", limit: 10_000 },
  );

  add(
    "DELETE",
    "/api/apps/:appId/alerts/:ruleId",
    (c) => {
      const rule = alerts.getRule(c.param("appId"), c.param("ruleId"));
      if (!rule || !alerts.deleteRule(c.param("appId"), rule.id)) return json({ error: "not found" }, 404);
      c.audit.target = rule.id;
      c.audit.details = { kind: rule.kind, name: rule.name };
      return noContent();
    },
    { guard: "manage", audit: "alert.delete" },
  );

  add(
    "POST",
    "/api/apps/:appId/alerts/test",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = z.object({ destination: z.string().max(40) }).safeParse(yield* c.body);
        if (!body.success || alerts.unknownDestination([body.data.destination]) !== null)
          return json({ error: "Unknown destination" }, 400);
        if (!alerts.test(a.id, body.data.destination))
          return json({ error: "Too many test notifications. Try again later." }, 429);
        c.audit.target = body.data.destination;
        return json({ queued: true }, 202);
      }),
    { guard: "manage", audit: "alert.test", limit: 1_000 },
  );

  // ───────── Scheduled digests (see digests.ts) ─────────

  const readDigest = (c: Ctx) =>
    Effect.gen(function* () {
      const parsed = digestSchema.safeParse(yield* c.body);
      if (!parsed.success) return json({ error: "Invalid digest" }, 400);
      const unknown = alerts.unknownDestination(parsed.data.destinations);
      if (unknown !== null) return json({ error: "Unknown destination" }, 400);
      return parsed.data;
    });
  const digestAudit = (d: { name: string; frequency: string; destinations: readonly string[]; enabled: boolean }) => ({
    name: d.name,
    frequency: d.frequency,
    destinations: d.destinations,
    enabled: d.enabled,
  });

  add(
    "POST",
    "/api/apps/:appId/digests",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const input = yield* readDigest(c);
        if (HttpServerResponse.isHttpServerResponse(input)) return input;
        if (digests.full(a.id)) return json({ error: `An app can have at most ${MAX_DIGESTS_PER_APP} digests` }, 409);
        const digest = digests.save(a.id, input);
        c.audit.target = digest.id;
        c.audit.details = digestAudit(digest);
        return json(digest, 201);
      }),
    { guard: "manage", audit: "digest.create", limit: 10_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/digests/:digestId",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a || !digests.get(a.id, c.param("digestId"))) return json({ error: "not found" }, 404);
        const input = yield* readDigest(c);
        if (HttpServerResponse.isHttpServerResponse(input)) return input;
        const digest = digests.save(a.id, input, c.param("digestId"));
        c.audit.target = digest.id;
        c.audit.details = digestAudit(digest);
        return json(digest);
      }),
    { guard: "manage", audit: "digest.update", limit: 10_000 },
  );

  add(
    "DELETE",
    "/api/apps/:appId/digests/:digestId",
    (c) => {
      const digest = digests.get(c.param("appId"), c.param("digestId"));
      if (!digest || !digests.remove(c.param("appId"), digest.id)) return json({ error: "not found" }, 404);
      c.audit.target = digest.id;
      c.audit.details = { name: digest.name };
      return noContent();
    },
    { guard: "manage", audit: "digest.delete" },
  );

  add(
    "POST",
    "/api/apps/:appId/digests/:digestId/send",
    (c) => {
      const digest = digests.get(c.param("appId"), c.param("digestId"));
      if (!digest) return json({ error: "not found" }, 404);
      if (!digests.sendNow(c.param("appId"), digest.id))
        return json({ error: "Too many test notifications. Try again later." }, 429);
      c.audit.target = digest.id;
      c.audit.details = { name: digest.name, destinations: digest.destinations };
      return json({ queued: true }, 202);
    },
    { guard: "manage", audit: "digest.test", limit: 1_000 },
  );

  // ───────── Saved cohorts ─────────
  // Definitions are per app; members are computed on read, one bounded page at a time (see cohorts.ts).

  const invalidCohort = (error: z.ZodError) => json({ error: "Invalid cohort", detail: issueOf(error) }, 400);
  const cohortAudit = (input: {
    name: string;
    definition: { match: string; activeDays: number; conditions: { type: string }[] };
  }) => ({
    // Condition types only: trait values may hold personal data.
    name: input.name,
    match: input.definition.match,
    activeDays: input.definition.activeDays,
    conditions: input.definition.conditions.map((x) => x.type),
  });
  const pageOptions = (c: Ctx) => {
    const cursor = c.query("cursor") || undefined;
    const limit = c.query("limit") ? Number(c.query("limit")) : undefined;
    if (!validCursor(cursor) || (limit !== undefined && !Number.isFinite(limit))) return null;
    return { ...(cursor ? { cursor } : {}), ...(limit !== undefined ? { limit } : {}) };
  };

  scoped("cohorts", (_c, a) => json(cohorts.list(a.id)));
  scoped("cohorts/:cohortId", (c, a) => {
    const cohort = cohorts.get(a.id, c.param("cohortId"));
    return cohort ? json(cohort) : json({ error: "not found" }, 404);
  });
  report("cohorts/:cohortId/members", (c, a) => {
    const cohort = cohorts.get(a.id, c.param("cohortId"));
    if (!cohort) return json({ error: "not found" }, 404);
    const page = pageOptions(c);
    if (!page) return json({ error: "Invalid page" }, 400);
    return json(cohorts.members(a.id, cohort.definition, page));
  });

  // Revenue and LTV by acquisition cohort (see ltv.ts). A saved cohort restricts the users to its current members.
  report("revenue/ltv", (c, a) => {
    const query = ltvQuerySchema.safeParse({
      group: c.query("group") || undefined,
      cohort: c.query("cohort") || undefined,
      from: c.query("from") || undefined,
      to: c.query("to") || undefined,
    });
    if (!query.success) return json({ error: "Invalid LTV query", detail: issueOf(query.error) }, 400);
    const span = ltv.resolveWindow(query.data);
    if (!span) return json({ error: "Invalid LTV query", detail: `from: use at most ${MAX_LTV_DAYS} days` }, 400);
    const cohort = query.data.cohort ? cohorts.get(a.id, query.data.cohort) : null;
    if (query.data.cohort && !cohort) return json({ error: "not found" }, 404);
    return json(ltv.report(a.id, query.data, span, cohort));
  });

  // Previewing a definition only reads data, even though it travels in a POST body.
  add(
    "POST",
    "/api/apps/:appId/cohorts/preview",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = z
          .object({ definition: definitionSchema, limit: z.number().int().min(1).max(100).default(20) })
          .safeParse(yield* c.body);
        if (!body.success) return invalidCohort(body.error);
        return json(cohorts.members(a.id, body.data.definition, { limit: body.data.limit }));
      }),
    { guard: "read", limit: 20_000, heavy: true },
  );

  add(
    "POST",
    "/api/apps/:appId/cohorts",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = cohortSchema.safeParse(yield* c.body);
        if (!body.success) return invalidCohort(body.error);
        if (cohorts.nameTaken(a.id, body.data.name)) return json({ error: "A cohort with that name already exists" }, 409);
        if (cohorts.full(a.id)) return json({ error: `An app can have at most ${MAX_COHORTS} cohorts` }, 409);
        const cohort = cohorts.create(a.id, body.data, c.principal?.id ?? null);
        c.audit.target = cohort.id;
        c.audit.details = cohortAudit(cohort);
        return json(cohort, 201);
      }),
    { guard: "write", audit: "cohort.create", limit: 20_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/cohorts/:cohortId",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        const id = c.param("cohortId");
        if (!a || !cohorts.get(a.id, id)) return json({ error: "not found" }, 404);
        const body = cohortSchema.safeParse(yield* c.body);
        if (!body.success) return invalidCohort(body.error);
        if (cohorts.nameTaken(a.id, body.data.name, id)) return json({ error: "A cohort with that name already exists" }, 409);
        const cohort = cohorts.update(a.id, id, body.data);
        if (!cohort) return json({ error: "not found" }, 404);
        c.audit.target = cohort.id;
        c.audit.details = cohortAudit(cohort);
        return json(cohort);
      }),
    { guard: "write", audit: "cohort.update", limit: 20_000 },
  );

  add(
    "DELETE",
    "/api/apps/:appId/cohorts/:cohortId",
    (c) => {
      const cohort = cohorts.get(c.param("appId"), c.param("cohortId"));
      if (!cohort || !cohorts.remove(c.param("appId"), cohort.id)) return json({ error: "not found" }, 404);
      c.audit.target = cohort.id;
      c.audit.details = { name: cohort.name };
      return noContent();
    },
    { guard: "write", audit: "cohort.delete" },
  );

  // ───────── Saved experiments ─────────
  // Definitions are per app; results, the SRM check and the verdict are computed on read (see experiments.ts).
  // They live under experiments/saved so the ad-hoc GET /api/apps/:appId/experiments keeps its contract.

  const invalidExperiment = (detail: string | undefined) => json({ error: "Invalid experiment", detail }, 400);
  const experimentAudit = (e: SavedExperiment, previous?: SavedExperiment) => ({
    name: e.name,
    key: e.key,
    goal: e.goal,
    status: e.status,
    variants: e.variants.length,
    ...(previous && previous.status !== e.status ? { previousStatus: previous.status } : {}),
  });
  /** Validates a body and fills in the variants from the flag, or returns the 400 response. */
  const experimentInput = (appId: string, body: unknown) => {
    const parsed = experimentSchema.safeParse(body);
    if (!parsed.success) return invalidExperiment(issueOf(parsed.error));
    const resolved = experiments.resolve(appId, parsed.data);
    return "problem" in resolved ? invalidExperiment(resolved.problem) : { input: parsed.data as ExperimentInput, ...resolved };
  };

  scoped("experiments/saved", (_c, a) => json({ experiments: experiments.list(a.id) }));
  scoped("experiments/saved/:experimentId", (c, a) => {
    const e = experiments.get(a.id, c.param("experimentId"));
    return e ? json(e) : json({ error: "not found" }, 404);
  });
  report("experiments/saved/:experimentId/results", (c, a) => {
    const e = experiments.get(a.id, c.param("experimentId"));
    if (!e) return json({ error: "not found" }, 404);
    const range = Math.min(Math.max(Math.trunc(days(c)) || 30, 1), 365);
    return json(experiments.results(a.id, e, range));
  });

  add(
    "POST",
    "/api/apps/:appId/experiments/saved",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = experimentInput(a.id, yield* c.body);
        if (!("input" in body)) return body;
        if (experiments.nameTaken(a.id, body.input.name))
          return json({ error: "An experiment with that name already exists" }, 409);
        if (experiments.full(a.id)) return json({ error: `An app can have at most ${MAX_EXPERIMENTS} experiments` }, 409);
        const e = experiments.create(a.id, body.input.name, body.input.status, body.definition, c.principal?.id ?? null);
        c.audit.target = e.id;
        c.audit.details = experimentAudit(e);
        return json(e, 201);
      }),
    { guard: "write", audit: "experiment.create", limit: 20_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/experiments/saved/:experimentId",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        const previous = a ? experiments.get(a.id, c.param("experimentId")) : null;
        if (!a || !previous) return json({ error: "not found" }, 404);
        const body = experimentInput(a.id, yield* c.body);
        if (!("input" in body)) return body;
        if (experiments.nameTaken(a.id, body.input.name, previous.id))
          return json({ error: "An experiment with that name already exists" }, 409);
        const e = experiments.update(a.id, previous, body.input.name, body.input.status, body.definition);
        c.audit.target = e.id;
        c.audit.details = experimentAudit(e, previous);
        return json(e);
      }),
    { guard: "write", audit: "experiment.update", limit: 20_000 },
  );

  add(
    "DELETE",
    "/api/apps/:appId/experiments/saved/:experimentId",
    (c) => {
      const e = experiments.get(c.param("appId"), c.param("experimentId"));
      if (!e || !experiments.remove(c.param("appId"), e.id)) return json({ error: "not found" }, 404);
      c.audit.target = e.id;
      c.audit.details = { name: e.name, key: e.key };
      return noContent();
    },
    { guard: "write", audit: "experiment.delete" },
  );

  // ───────── Surveys (admin) ─────────
  // Reading surveys and their results needs read access to the app; changing them needs write, like experiments.

  const invalidSurvey = (error: z.ZodError) => json({ error: "Invalid survey", detail: issueOf(error) }, 400);
  /** Never the prompts or answers: only what identifies the survey and what changed. */
  const surveyAudit = (s: Survey, previous?: Survey) => ({
    name: s.name,
    status: s.status,
    questions: s.questions.length,
    ...(previous && previous.status !== s.status ? { previousStatus: previous.status } : {}),
  });
  const surveyOf = (c: Ctx) => surveys.get(c.param("appId"), c.param("surveyId"));

  scoped("surveys", (_c, a) => json({ surveys: surveys.list(a.id) }));
  scoped("surveys/:surveyId", (c, a) => {
    const s = surveys.get(a.id, c.param("surveyId"));
    return s ? json(s) : json({ error: "not found" }, 404);
  });
  report("surveys/:surveyId/results", (c, a) => {
    const s = surveys.get(a.id, c.param("surveyId"));
    return s ? json(surveys.results(s)) : json({ error: "not found" }, 404);
  });
  // Older text answers, one page at a time: pass `nextCursor` back as `cursor`.
  report("surveys/:surveyId/answers/:questionId", (c, a) => {
    const s = surveys.get(a.id, c.param("surveyId"));
    const question = s?.questions.find((x) => x.id === c.param("questionId"));
    if (!s || question?.type !== "text") return json({ error: "not found" }, 404);
    const cursor = parseCursor(c.query("cursor"));
    const limit = c.query("limit") ? Number(c.query("limit")) : undefined;
    if (cursor === null || (limit !== undefined && !Number.isFinite(limit))) return json({ error: "Invalid page" }, 400);
    return json(
      surveys.textAnswers(s, question.id, { ...(cursor ? { cursor } : {}), ...(limit !== undefined ? { limit } : {}) }),
    );
  });

  add(
    "POST",
    "/api/apps/:appId/surveys",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = surveySchema.safeParse(yield* c.body);
        if (!body.success) return invalidSurvey(body.error);
        if (surveys.full(a.id)) return json({ error: `An app can have at most ${MAX_SURVEYS} surveys` }, 409);
        const s = surveys.create(a.id, body.data, c.principal?.id ?? null);
        c.audit.target = s.id;
        c.audit.details = surveyAudit(s);
        return json(s, 201);
      }),
    { guard: "write", audit: "survey.create", limit: 50_000 },
  );

  add(
    "PUT",
    "/api/apps/:appId/surveys/:surveyId",
    (c) =>
      Effect.gen(function* () {
        const previous = surveyOf(c);
        if (!previous) return json({ error: "not found" }, 404);
        const body = surveySchema.safeParse(yield* c.body);
        if (!body.success) return invalidSurvey(body.error);
        const s = surveys.update(c.param("appId"), previous, body.data);
        if ("error" in s) return json({ error: "Questions can only change while the survey is a draft" }, 409);
        c.audit.target = s.id;
        c.audit.details = surveyAudit(s);
        return json(s);
      }),
    { guard: "write", audit: "survey.update", limit: 50_000 },
  );

  for (const [action, to] of [
    ["start", "active"],
    ["stop", "stopped"],
  ] as const)
    add(
      "POST",
      `/api/apps/:appId/surveys/:surveyId/${action}`,
      (c) => {
        const previous = surveyOf(c);
        if (!previous) return json({ error: "not found" }, 404);
        const s = surveys.transition(c.param("appId"), previous, to);
        if ("error" in s)
          return json({ error: to === "active" ? "The survey is already active" : "Only an active survey can be stopped" }, 409);
        c.audit.target = s.id;
        c.audit.details = surveyAudit(s, previous);
        return json(s);
      },
      { guard: "write", audit: `survey.${action}` },
    );

  add(
    "DELETE",
    "/api/apps/:appId/surveys/:surveyId",
    (c) => {
      const s = surveyOf(c);
      if (!s || !surveys.remove(c.param("appId"), s.id)) return json({ error: "not found" }, 404);
      c.audit.target = s.id;
      c.audit.details = { name: s.name, status: s.status };
      return noContent();
    },
    { guard: "write", audit: "survey.delete" },
  );

  // ───────── Audit log and Security Center (admins only) ─────────

  get(
    "/api/audit",
    (c) =>
      json(
        audit.list({
          limit: Math.min(Math.max(Number(c.query("limit") ?? 50) || 50, 1), 200),
          ...(c.query("before") ? { before: Number(c.query("before")) } : {}),
          ...(c.query("action") ? { action: c.query("action") } : {}),
          ...(c.query("appId") ? { appId: c.query("appId") } : {}),
          ...(c.query("actorId") ? { actorId: c.query("actorId") } : {}),
        }),
      ).pipe(HttpServerResponse.setHeaders(noStore)),
    { guard: "admin" },
  );

  get(
    "/api/security",
    () =>
      json({
        checkedAt: now(),
        checks: securityChecks({
          db,
          audit,
          publicUrl: config.publicUrl,
          adminToken: config.adminToken,
          adminTokenSource: config.adminTokenSource,
          backupStatus: config.backupStatus,
          limitOf: (appId) => limits.settings(appId),
          now,
        }),
      }).pipe(HttpServerResponse.setHeaders(noStore)),
    { guard: "admin" },
  );

  get("/api/system", () => json(system()).pipe(HttpServerResponse.setHeaders(noStore)), { guard: "admin" });

  // Public, for load balancers and the container HEALTHCHECK: says nothing but whether the database answers.
  get("/health", () => {
    try {
      db.prepare("SELECT 1 FROM apps LIMIT 1").get();
      return json({ ok: true });
    } catch {
      return json({ ok: false }, 503);
    }
  });
  add("*", "/api/*", () => json({ error: "not found" }, 404), { guard: "session" });

  /** Route layer, to be served with HttpRouter.serve. */
  const layer = HttpRouter.addAll(routes);
  const web = HttpRouter.toWebHandler(layer.pipe(Layer.provide(HttpServer.layerServices)), { disableLogger: true });
  /** Fetch-style entry point. Relative URLs resolve against http://localhost. */
  const request = (input: string | URL | Request, init?: RequestInit) =>
    web.handler(input instanceof Request ? input : new Request(new URL(String(input), "http://localhost").href, init));
  /** Runs the handler of a heavy route. This is the query worker's side of `Config.queries`. */
  const answer = async ({ method, route, url, params, principal, body }: HeavyRequest): Promise<HeavyResponse> => {
    const handler = heavyHandlers.get(`${method} ${route}`);
    if (!handler) throw new Error(`${method} ${route} is not a heavy route`);
    const result = handler(
      createContext({
        url: new URL(url),
        params,
        principal,
        remote: undefined,
        header: () => undefined,
        bytes: Effect.succeed(body),
      }),
    );
    const response = HttpServerResponse.toWeb(
      HttpServerResponse.isHttpServerResponse(result) ? result : await Effect.runPromise(result),
    );
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: new Uint8Array(await response.arrayBuffer()),
    };
  };
  return { layer, fetch: web.handler, request, answer, dispose: web.dispose, privacy, audit, alerts, digests };
};
