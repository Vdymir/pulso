import { gunzipSync } from "node:zlib";
import { Effect, Option } from "effect";
import { HttpServerResponse } from "effect/http";
import type { z } from "zod";
import { evaluateAll } from "../flags.ts";
import { batchSchema, feedbackSchema } from "../ingest.ts";
import { verifyAuthorization, verifySignature } from "../revenuecat.ts";
import type { AppRow, Services } from "../services.ts";
import { surveyResponseSchema, surveysRequestSchema } from "../surveys.ts";
import { type Ctx, decodeJson, json, type Response } from "./http.ts";
import { corsHeaders, type Router } from "./router.ts";

/** Public API that SDKs and the RevenueCat webhook call (/v1). */
export const sdkRoutes = (
  { add, post }: Router,
  { health, ingest, limits, rc, surveys, appByKey, appById, loadFlags }: Services,
) => {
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
    { limit: 1_000_000, admit: underLimit, stores: true },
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
    { admit: underLimit, stores: true, tooLarge: () => json({ message: "Screenshot is too large" }, 413) },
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
    { limit: 100_000, admit: underLimit, stores: true },
  );

  // ───────── RevenueCat ─────────

  post(
    "/v1/integrations/revenuecat/:appId",
    (c) =>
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
    { stores: true },
  );
};
