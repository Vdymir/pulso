import { backendQuerySchema, type BackendQuery } from "../backend-trace-schemas.ts";
import type { AppRow, Services } from "../services.ts";
import { type Ctx, issueOf, json } from "./http.ts";
import type { Router } from "./router.ts";

/** The spans that backends sent and how the reception goes (protocol/backend-traces.md). */
export const backendTraceRoutes = (
  { report, scoped }: Router,
  { backendTraces, backendTraceReport, backendLogs, distributedTraces }: Services,
) => {
  const notFound = () => json({ error: "not found" }, 404);
  const query = (read: (appId: string, query: BackendQuery) => object) => (c: Ctx, a: AppRow) => {
    const asked = backendQuerySchema.safeParse(c.queries);
    return asked.success
      ? json(read(a.id, asked.data))
      : json({ error: "Invalid filters", detail: issueOf(asked.error) ?? null }, 400);
  };
  report("backend-traces", query(backendTraceReport.traces));
  report("backend-operations", query(backendTraceReport.operations));
  report("backend-traces/:traceId", (c, a) => {
    const traceId = c.param("traceId").toLowerCase();
    const found = /^[0-9a-f]{32}$/.test(traceId) ? backendTraceReport.trace(a.id, traceId) : null;
    return found ? json(found) : notFound();
  });
  // It says whose request it was, as the routes of sessions do, and asks for the same role.
  report("distributed-traces/:traceId", (c, a) => {
    const traceId = c.param("traceId").toLowerCase();
    const found = /^[0-9a-f]{32}$/.test(traceId) ? distributedTraces.get(a.id, traceId) : null;
    return found ? json(found) : notFound();
  });
  scoped("backend-telemetry", (_c, a) => json({ ...backendTraces.status(a.id), logs: backendLogs.status(a.id) }));
};
