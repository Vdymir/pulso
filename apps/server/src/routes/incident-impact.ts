import { Effect } from "effect";
import { MonitorProblem } from "../monitors.ts";
import { serviceTelemetryInputSchema } from "../service-telemetry-schemas.ts";
import type { Services } from "../services.ts";
import { issueOf, json } from "./http.ts";
import type { Router } from "./router.ts";

const notFound = () => json({ error: "not found" }, 404);
const found = (x: object | null) => (x ? json(x) : notFound());

/**
 * What happened in the apps during an incident of a service, and what joins that service to their telemetry
 * (protocol/incident-impact.md). Choosing it takes `manage`, like the service itself.
 */
export const incidentImpactRoutes = ({ add, report, requireApp }: Router, { incidentImpact, serviceTelemetry }: Services) => {
  report("service-incidents/:id/impact", (c, a) => found(incidentImpact.get(a.id, c.param("id"))));
  report("issues/:issueId/service-incidents", (c, a) => found(incidentImpact.ofIssue(a.id, c.param("issueId"))));
  report("services/:id/telemetry", (c, a) => found(serviceTelemetry.get(a.id, c.param("id"))));
  add(
    "PUT",
    "/api/apps/:appId/services/:id/telemetry",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const input = serviceTelemetryInputSchema.safeParse(yield* c.body);
        if (!input.success) return json({ error: "Invalid telemetry", detail: issueOf(input.error) ?? null }, 400);
        const saved = serviceTelemetry.save(a.id, c.param("id"), input.data);
        if (saved instanceof MonitorProblem) return json({ error: saved.error }, saved.status);
        const { requests, flows } = input.data;
        c.audit.skip = !saved.changed;
        c.audit.details = {
          name: saved.service.name,
          environment: saved.service.environment,
          requests: requests.map((r) => `${r.host ?? ""}${r.path ?? ""}`),
          flows: flows.map((f) => `${f.from.name} > ${f.to.name}`),
        };
        return found(serviceTelemetry.get(a.id, c.param("id")));
      }),
    { guard: "manage", audit: "service.telemetry", limit: 20_000 },
  );
};
