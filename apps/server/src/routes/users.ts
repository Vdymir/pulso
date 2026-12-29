import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { exportBackend } from "../backend-export.ts";
import type { Services } from "../services.ts";
import { sessionTimelines } from "../session-timeline.ts";
import { TELEMETRY_ADVICE } from "../telemetry-file.ts";
import { telemetryUsed } from "../telemetry-lost.ts";
import { hasOldTelemetry } from "../telemetry-move.ts";
import { json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/** One user: timeline, sessions, export and erasure. */
export const userRoutes = ({ add, get, requireApp, report }: Router, { db, privacy, metrics, telemetry, erasures }: Services) => {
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
        if (!erasures) return json({ error: "Read only" }, 503);
        return yield* erasures.eraseUser(a.id, key).pipe(
          Effect.map(() => noContent()),
          // What came from the backends is only found through what the apps sent, so nothing can go without it.
          Effect.catchTag("TelemetryUnavailable", ({ problem }) =>
            Effect.succeed(
              json({ error: "Nothing was erased: the telemetry is not available", detail: TELEMETRY_ADVICE[problem] }, 503),
            ),
          ),
        );
      }),
    { guard: "manage", audit: "user.erase", finishes: true },
  );
  report("users/:userKey", (c, a) => json(metrics.userTimeline(a.id, c.param("userKey") ?? "")));
  const sessions = sessionTimelines(db, telemetry.links);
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
      const missed = telemetry.misses();
      const { backendSpans, backendLogs } = exportBackend(db, { spans: telemetry.links, logs: telemetry.logLinks }, a.id, user);
      // Leaving them out without a word would look as if there were none.
      const problem =
        telemetry.misses() !== missed ? (telemetry.problem() ?? "locked") : hasOldTelemetry(db) ? ("moving" as const) : null;
      const incomplete = problem !== null && telemetryUsed(db);
      const backend = {
        ...(backendSpans && { backendSpans }),
        ...(backendLogs && { backendLogs }),
        ...(incomplete && { backendTelemetry: { complete: false, detail: TELEMETRY_ADVICE[problem] } }),
      };
      return json({ ...privacy.exportUser(a.id, user), ...backend }).pipe(
        HttpServerResponse.setHeaders({ "cache-control": "no-store", "content-disposition": `attachment; filename="${name}"` }),
      );
    },
    { guard: "manage", audit: "user.export", heavy: true },
  );
};
