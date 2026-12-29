import type { z } from "zod";
import { backendLogGroupQuerySchema, backendLogQuerySchema } from "../backend-log-schemas.ts";
import type { AppRow, Services } from "../services.ts";
import type { TelemetryReads } from "../telemetry-reads.ts";
import { type Ctx, issueOf, json, telemetryDown } from "./http.ts";
import type { Router } from "./router.ts";

/**
 * The logs that backends sent (protocol/backend-logs.md). They lead to the traces of people, so they ask for the same role as
 * the joined traces and the sessions.
 */
export const backendLogRoutes = ({ report }: Router, { telemetry }: Services) => {
  type Report = Parameters<Parameters<TelemetryReads["read"]>[0]>[0]["logReport"];
  const query =
    <T>(schema: z.ZodType<T>, read: (report: Report, appId: string, query: T) => object) =>
    (c: Ctx, a: AppRow) => {
      const asked = schema.safeParse(c.queries);
      return asked.success
        ? telemetry.read(
            (r) => json(read(r.logReport, a.id, asked.data)),
            () => telemetryDown(telemetry.problem()),
          )
        : json({ error: "Invalid filters", detail: issueOf(asked.error) ?? null }, 400);
    };
  report(
    "backend-logs",
    query(backendLogQuerySchema, (r, appId, asked) => r.search(appId, asked)),
  );
  report(
    "backend-log-groups",
    query(backendLogGroupQuerySchema, (r, appId, asked) => r.groups(appId, asked)),
  );
};
