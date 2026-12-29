import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import {
  BACKEND_LIMITS as LIMITS,
  type BackendCredential,
  backendCredentialChangeSchema,
  backendCredentialInputSchema,
  backendRotationSchema,
} from "../backend-trace-schemas.ts";
import type { Services } from "../services.ts";
import { type Ctx, issueOf, json, noContent, noStore } from "./http.ts";
import type { Router } from "./router.ts";

/** What backends send their traces and logs with, and which of them each one may write (protocol/backend-traces.md). */
export const backendCredentialRoutes = (
  { add, requireApp, scoped }: Router,
  { backendCredentials, backendLimits, backendLogLimits }: Services,
) => {
  const notFound = () => json({ error: "not found" }, 404);
  scoped("backend-credentials", (_c, a) => json({ credentials: backendCredentials.list(a.id) }), { guard: "manage" });
  const write = (audit: string) => ({ guard: "manage", audit, limit: 2_000 }) as const;
  /** The answer that has the secret, once. */
  const shown = (c: Ctx, created: { credential: BackendCredential; secret: string }, status: number) => {
    const { id, name, environment, service, signals, logs } = created.credential;
    c.audit.target = id;
    c.audit.details = {
      ...c.audit.details,
      name,
      environment,
      ...(service === null ? {} : { service }),
      ...(signals.includes("logs") ? { signals, ...logs } : {}),
    };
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
    "PATCH",
    "/api/apps/:appId/backend-credentials/:id",
    (c) =>
      Effect.gen(function* () {
        const input = backendCredentialChangeSchema.safeParse(yield* c.body);
        if (!input.success) return json({ error: "Invalid credential", detail: issueOf(input.error) ?? null }, 400);
        const [appId, id] = [c.param("appId"), c.param("id")];
        const before = backendCredentials.get(appId, id);
        const after = before && backendCredentials.change(appId, id, input.data);
        if (!before || !after) return notFound();
        const saved = ({ signals, logs }: BackendCredential) => ({ signals, ...logs });
        c.audit.details = { name: after.name, before: saved(before), after: saved(after) };
        c.audit.skip = [before, after].every(
          ({ signals, logs }) =>
            signals.join() === before.signals.join() &&
            logs?.minLevel === before.logs?.minLevel &&
            logs?.text === before.logs?.text,
        );
        return json({ credential: after });
      }),
    write("backend_credential.update"),
  );
  add(
    "DELETE",
    "/api/apps/:appId/backend-credentials/:id",
    (c) => {
      const [appId, id] = [c.param("appId"), c.param("id")];
      const before = backendCredentials.get(appId, id);
      if (!before || !backendCredentials.remove(appId, id)) return notFound();
      backendLimits.forget(id);
      backendLogLimits.forget(id);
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
