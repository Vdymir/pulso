import { HttpServerResponse } from "effect/http";
import { securityChecks } from "../security.ts";
import type { Services } from "../services.ts";
import { json, noStore } from "./http.ts";
import type { Router } from "./router.ts";

/** Audit log, Security Center and server status (admins only), and the public health check. */
export const systemRoutes = ({ add, get }: Router, { db, config, now, audit, limits, system, background }: Services) => {
  get(
    "/api/audit",
    (c) =>
      json(
        audit.list({
          limit: Math.min(Math.max(Number(c.query("limit") ?? 50) || 50, 1), 200),
          ...(c.query("before") ? { before: Number(c.query("before")) } : {}),
          ...(c.query("action") ? { action: c.query("action") } : {}),
          ...(c.query("appId") ? { appId: c.query("appId") } : {}),
          ...(c.query("actorId") ? { actorId: c.query("actorId") } : {}),
        }),
      ).pipe(HttpServerResponse.setHeaders(noStore)),
    { guard: "admin" },
  );

  get(
    "/api/security",
    () =>
      json({
        checkedAt: now(),
        checks: securityChecks({
          db,
          audit,
          publicUrl: config.publicUrl,
          adminToken: config.adminToken,
          adminTokenSource: config.adminTokenSource,
          backupStatus: config.backupStatus,
          limitOf: (appId) => limits.settings(appId),
          now,
        }),
      }).pipe(HttpServerResponse.setHeaders(noStore)),
    { guard: "admin" },
  );

  get("/api/system", () => json(system()).pipe(HttpServerResponse.setHeaders(noStore)), { guard: "admin" });

  // Public, for load balancers and the container HEALTHCHECK: says nothing but whether the database answers. Probes also
  // ask, with ?background=1, whether alerts and monitors go on. It is still a 200, or something could restart the server.
  get("/health", (c) => {
    try {
      db.prepare("SELECT 1 FROM apps LIMIT 1").get();
      return json({ ok: true, ...(c.query("background") === "1" ? { background: background.state() } : {}) }).pipe(
        HttpServerResponse.setHeaders(noStore),
      );
    } catch {
      return json({ ok: false }, 503);
    }
  });
  add("*", "/api/*", () => json({ error: "not found" }, 404), { guard: "session" });
};
