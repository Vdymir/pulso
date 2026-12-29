import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import {
  BACKEND_LIMITS as LIMITS,
  type BackendCredential,
  backendCredentialInputSchema,
  backendQuerySchema,
  type BackendQuery,
  backendRotationSchema,
} from "../backend-trace-schemas.ts";
import type { AppRow, Services } from "../services.ts";
import { type Ctx, issueOf, json, noContent, noStore } from "./http.ts";
import type { Router } from "./router.ts";

/** What backends sent, what they send it with and how the reception goes (protocol/backend-traces.md). */
export const backendTraceRoutes = (
  { add, report, requireApp, scoped }: Router,
  { backendCredentials, backendLimits, backendTraces, backendTraceReport, distributedTraces }: Services,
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
  scoped("backend-telemetry", (_c, a) => json(backendTraces.status(a.id)));

  scoped("backend-credentials", (_c, a) => json({ credentials: backendCredentials.list(a.id) }), { guard: "manage" });
  const write = (audit: string) => ({ guard: "manage", audit, limit: 2_000 }) as const;
  /** The answer that has the secret, once. */
  const shown = (c: Ctx, created: { credential: BackendCredential; secret: string }, status: number) => {
    const { id, name, environment, service } = created.credential;
    c.audit.target = id;
    c.audit.details = { ...c.audit.details, name, environment, ...(service === null ? {} : { service }) };
    return json(created, status).pipe(HttpServerResponse.setHeaders(noStore));
  };
  add(
    "POST",
    "/api/apps/:appId/backend-credentials",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const input = backendCredentialInputSchema.safeParse(yield* c.body);
        if (!input.success) return json({ error: "Invalid credential", detail: issueOf(input.error) ?? null }, 400);
        const created = backendCredentials.create(a.id, input.data, c.principal?.email ?? c.principal?.id ?? null);
        return created
          ? shown(c, created, 201)
          : json({ error: `An app can have at most ${LIMITS.credentialsPerApp} backend credentials` }, 409);
      }),
    write("backend_credential.create"),
  );
  add(
    "POST",
    "/api/apps/:appId/backend-credentials/:id/rotation",
    (c) =>
      Effect.gen(function* () {
        const input = backendRotationSchema.safeParse((yield* c.body) ?? {});
        if (!input.success) return json({ error: "Invalid credential", detail: issueOf(input.error) ?? null }, 400);
        const rotated = backendCredentials.rotate(c.param("appId"), c.param("id"), input.data.overlapHours);
        if (!rotated) return notFound();
        c.audit.details = { overlapHours: input.data.overlapHours };
        return shown(c, rotated, 200);
      }),
    write("backend_credential.rotate"),
  );
  add(
    "DELETE",
    "/api/apps/:appId/backend-credentials/:id",
    (c) => {
      const [appId, id] = [c.param("appId"), c.param("id")];
      const before = backendCredentials.get(appId, id);
      if (!before || !backendCredentials.remove(appId, id)) return notFound();
      backendLimits.forget(id);
      c.audit.details = {
        name: before.name,
        environment: before.environment,
        ...(before.service && { service: before.service }),
      };
      return noContent();
    },
    write("backend_credential.revoke"),
  );
};
