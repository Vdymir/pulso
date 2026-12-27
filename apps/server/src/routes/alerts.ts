import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { z } from "zod";
import { ruleSchema } from "../alerts.ts";
import { digestSchema, MAX_DIGESTS_PER_APP } from "../digests.ts";
import type { Services } from "../services.ts";
import { type Ctx, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

const onlyIssues = { error: "GitHub Issues and Jira only take new issues and regressions" };

/**
 * Outbound alert rules and scheduled digests. Both are per app; destinations come from the server configuration
 * and are only referenced by ID.
 */
export const alertRoutes = ({ add, get, requireApp, scoped }: Router, { alerts, digests }: Services) => {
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
      const { kind, destinations } = parsed.data;
      if (kind !== "new_issue" && kind !== "regression" && alerts.hasTracker(destinations)) return json(onlyIssues, 400);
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
      if (alerts.hasTracker(parsed.data.destinations)) return json(onlyIssues, 400);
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
};
