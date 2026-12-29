import type { z } from "zod";
import { backendLogGroupQuerySchema, backendLogQuerySchema } from "../backend-log-schemas.ts";
import type { AppRow, Services } from "../services.ts";
import { type Ctx, issueOf, json } from "./http.ts";
import type { Router } from "./router.ts";

/**
 * The logs that backends sent (protocol/backend-logs.md). They lead to the traces of people, so they ask for the same role as
 * the joined traces and the sessions.
 */
export const backendLogRoutes = ({ report }: Router, { backendLogReport }: Services) => {
  const query =
    <T>(schema: z.ZodType<T>, read: (appId: string, query: T) => object) =>
    (c: Ctx, a: AppRow) => {
      const asked = schema.safeParse(c.queries);
      return asked.success
        ? json(read(a.id, asked.data))
        : json({ error: "Invalid filters", detail: issueOf(asked.error) ?? null }, 400);
    };
  report("backend-logs", query(backendLogQuerySchema, backendLogReport.search));
  report("backend-log-groups", query(backendLogGroupQuerySchema, backendLogReport.groups));
};
