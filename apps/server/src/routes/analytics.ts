import { Effect } from "effect";
import { z } from "zod";
import {
  ATTRIBUTION_MODELS,
  CAMPAIGN_FIELDS,
  attribution,
  campaignConversion,
  conversionQuery,
  windowDaysParam,
  type AttributionModel,
  type CampaignField,
} from "../attribution.ts";
import { breakdownSchema, funnelSchema, pathsSchema } from "../explore.ts";
import { ltvQuerySchema, MAX_DAYS as MAX_LTV_DAYS } from "../ltv.ts";
import { rangeOf, type Row } from "../metrics.ts";
import type { AppRow, Services } from "../services.ts";
import { PLAN_CHECK_LIMIT, planCheckSchema } from "../tracking-plan.ts";
import { days, issueOf, json } from "./http.ts";
import type { Router } from "./router.ts";

/** Reports over events, sessions, errors and purchases. */
export const analyticsRoutes = (
  { add, requireApp, scoped, report }: Router,
  {
    db,
    backendLinks,
    health,
    metrics,
    explore,
    symbols,
    releaseHealth,
    performanceReleases,
    cohorts,
    ltv,
    trackingPlan,
  }: Services,
) => {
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
  report("performance/releases", (c, a) => {
    const name = c.query("name") || undefined;
    if (name !== undefined && name.length > 120) return json({ error: "The metric name is too long" }, 400);
    return json(performanceReleases(a.id, rangeOf(days(c)), name));
  });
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
    if (!result) return json({ error: "not found" }, 404);
    // Whether distributed-traces/:traceId has more to say than this one.
    const joined = result.spans.some((s) => s.propagated) || backendLinks.present(a.id, [traceId]).size > 0;
    return json(joined ? { ...result, joined } : result);
  });
  report("release-health", (c, a) => json(releaseHealth(a.id, rangeOf(days(c)))));
  report("revenue", (c, a) => json(metrics.revenue(a.id, rangeOf(days(c)), c.query("sandbox") === "1")));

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
};
