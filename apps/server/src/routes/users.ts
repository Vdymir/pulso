import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { exportBackend } from "../backend-export.ts";
import { eraseUser } from "../erase.ts";
import type { Services } from "../services.ts";
import { sessionTimelines } from "../session-timeline.ts";
import { json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/** One user: timeline, sessions, export and erasure. */
export const userRoutes = (
  { add, get, requireApp, report }: Router,
  { db, now, privacy, metrics, backendLinks, backendLogLinks }: Services,
) => {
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
        eraseUser(db, a.id, key, now);
        return noContent();
      }),
    { guard: "manage", audit: "user.erase" },
  );
  report("users/:userKey", (c, a) => json(metrics.userTimeline(a.id, c.param("userKey") ?? "")));
  const sessions = sessionTimelines(db, backendLinks);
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
      const { backendSpans, backendLogs } = exportBackend(db, { spans: backendLinks, logs: backendLogLinks }, a.id, user);
      const backend = { ...(backendSpans && { backendSpans }), ...(backendLogs && { backendLogs }) };
      return json({ ...privacy.exportUser(a.id, user), ...backend }).pipe(
        HttpServerResponse.setHeaders({ "cache-control": "no-store", "content-disposition": `attachment; filename="${name}"` }),
      );
    },
    { guard: "manage", audit: "user.export", heavy: true },
  );
};
