import { Effect } from "effect";
import { MAX_INCIDENTS } from "../external-incidents.ts";
import { externalIncidentSchema, recommendationInput, recommendationSettingsSchema } from "../release-recommendation-schemas.ts";
import type { Services } from "../services.ts";
import { type Ctx, issueOf, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

const notFound = () => json({ error: "not found" }, 404);

/**
 * What to do with a release (protocol/release-recommendation.md). Asking for one only reads. What people decide here
 * are the thresholds of the app and the incidents that Pulso cannot see. No route changes a rollout.
 */
export const releaseRecommendationRoutes = (
  { add, requireApp, scoped, report }: Router,
  { releaseRecommendations: recommendations }: Services,
) => {
  const { incidents } = recommendations;
  report("release-recommendations", (_c, a) => Effect.map(recommendations.list(a.id), (answer) => json(answer)));

  add(
    "POST",
    "/api/apps/:appId/release-recommendations",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const refuse = (detail: string | null) => json({ error: "Invalid release recommendation", detail }, 400);
        const input = recommendationInput.safeParse(yield* c.body);
        if (!input.success) return refuse(issueOf(input.error) ?? null);
        const answer = yield* recommendations.recommend(a.id, input.data);
        return typeof answer === "string" ? refuse(answer) : json(answer);
      }),
    { guard: "read", heavy: true, limit: 100_000 },
  );

  scoped("release-recommendations/settings", (_c, a) => json(recommendations.settings(a.id)));
  add(
    "PUT",
    "/api/apps/:appId/release-recommendations/settings",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const input = recommendationSettingsSchema.safeParse(yield* c.body);
        if (!input.success) return json({ error: "Invalid recommendation settings", detail: issueOf(input.error) ?? null }, 400);
        const before = recommendations.settings(a.id);
        const after = recommendations.saveSettings(a.id, input.data);
        // Changing the rules in the middle of a rollout changes its answer, so the log keeps what they were.
        const changed = (Object.keys({ ...before, ...after }) as (keyof typeof after)[]).filter(
          (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
        );
        c.audit.skip = changed.length === 0;
        c.audit.details = {
          before: Object.fromEntries(changed.map((key) => [key, before[key] ?? null])),
          after: Object.fromEntries(changed.map((key) => [key, after[key] ?? null])),
        };
        return json(after);
      }),
    { guard: "manage", audit: "recommendation.settings", limit: 20_000 },
  );

  // ───────── Incidents outside the app ─────────

  const readIncident = (c: Ctx) =>
    Effect.map(c.body, (body) => {
      const input = externalIncidentSchema.safeParse(body);
      return input.success
        ? { ok: true as const, input: input.data }
        : {
            ok: false as const,
            response: json({ error: "Invalid external incident", detail: issueOf(input.error) ?? null }, 400),
          };
    });
  const auditOf = ({
    title,
    startedAt,
    endedAt,
    platform,
  }: {
    title: string;
    startedAt: number;
    endedAt: number | null;
    platform: string | null;
  }) => ({
    name: title,
    startedAt,
    endedAt,
    platform,
  });

  scoped("external-incidents", (_c, a) => json({ incidents: incidents.list(a.id) }));
  add(
    "POST",
    "/api/apps/:appId/external-incidents",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const body = yield* readIncident(c);
        if (!body.ok) return body.response;
        if (incidents.full(a.id)) return json({ error: `An app can have at most ${MAX_INCIDENTS} external incidents` }, 409);
        const incident = incidents.save(a.id, body.input);
        c.audit.target = incident.id;
        c.audit.details = auditOf(incident);
        return json(incident, 201);
      }),
    { audit: "incident.create", limit: 10_000 },
  );
  add(
    "PUT",
    "/api/apps/:appId/external-incidents/:id",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a || !incidents.get(a.id, c.param("id"))) return notFound();
        const body = yield* readIncident(c);
        if (!body.ok) return body.response;
        const incident = incidents.save(a.id, body.input, c.param("id"));
        c.audit.details = auditOf(incident);
        return json(incident);
      }),
    { audit: "incident.update", limit: 10_000 },
  );
  add(
    "DELETE",
    "/api/apps/:appId/external-incidents/:id",
    (c) => {
      const incident = incidents.get(c.param("appId"), c.param("id"));
      if (!incident || !incidents.remove(c.param("appId"), incident.id)) return notFound();
      c.audit.details = auditOf(incident);
      return noContent();
    },
    { audit: "incident.delete" },
  );
};
