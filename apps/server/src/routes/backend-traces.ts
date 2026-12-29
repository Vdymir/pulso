import { backendQuerySchema, type BackendQuery } from "../backend-trace-schemas.ts";
import type { AppRow, Services } from "../services.ts";
import type { TelemetryReads } from "../telemetry-reads.ts";
import { type Ctx, issueOf, json, telemetryDown } from "./http.ts";
import type { Router } from "./router.ts";

/** The spans that backends sent and how the reception goes (protocol/backend-traces.md). */
export const backendTraceRoutes = (
  { report, scoped }: Router,
  { backendTraces, backendLogs, distributedTraces, telemetry, telemetryWriter }: Services,
) => {
  const notFound = () => json({ error: "not found" }, 404);
  const down = () => telemetryDown(telemetry.problem());
  type Report = Parameters<Parameters<TelemetryReads["read"]>[0]>[0]["traceReport"];
  const query = (read: (report: Report, appId: string, query: BackendQuery) => object) => (c: Ctx, a: AppRow) => {
    const asked = backendQuerySchema.safeParse(c.queries);
    return asked.success
      ? telemetry.read((r) => json(read(r.traceReport, a.id, asked.data)), down)
      : json({ error: "Invalid filters", detail: issueOf(asked.error) ?? null }, 400);
  };
  report(
    "backend-traces",
    query((r, appId, asked) => r.traces(appId, asked)),
  );
  report(
    "backend-operations",
    query((r, appId, asked) => r.operations(appId, asked)),
  );
  report("backend-traces/:traceId", (c, a) => {
    const traceId = c.param("traceId").toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(traceId)) return notFound();
    return telemetry.read((r) => {
      const found = r.traceReport.trace(a.id, traceId);
      return found ? json(found) : notFound();
    }, down);
  });
  // It says whose request it was, as the routes of sessions do, and asks for the same role.
  report("distributed-traces/:traceId", (c, a) => {
    const traceId = c.param("traceId").toLowerCase();
    const found = /^[0-9a-f]{32}$/.test(traceId) ? distributedTraces.get(a.id, traceId) : null;
    return found ? json(found) : notFound();
  });
  scoped("backend-telemetry", (_c, a) => {
    const writing = telemetryWriter?.state() ?? { problem: null, moving: null };
    const status = { ...backendTraces.status(a.id), logs: backendLogs.status(a.id) };
    // What is wrong when it is written tells more than what is wrong when it is read.
    return json({ ...status, telemetry: { problem: writing.problem ?? telemetry.problem(), moving: writing.moving } });
  });
};
