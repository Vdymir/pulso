import { Effect } from "effect";
import type { Principal } from "../access.ts";
import { definitionSchema as reportDefinitionSchema, MAX_REPORTS_PER_APP, reportSchema, reportUpdateSchema } from "../reports.ts";
import type { Services } from "../services.ts";
import { json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/**
 * Customizable dashboards. Reading and running them needs read access to the app, saving needs write, and
 * private reports are only visible to whoever created them. See ../reports.ts.
 */
export const reportRoutes = ({ add, requireApp, scoped, report }: Router, { reports }: Services) => {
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
};
