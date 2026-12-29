import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { PROBE_LIMITS as LIMITS, probeInputSchema, probeReportSchema } from "../probe-schemas.ts";
import type { Services } from "../services.ts";
import { type Ctx, issueOf, json, noContent, noStore } from "./http.ts";
import type { Router } from "./router.ts";

/** External probes: their reports, with the credential of each one, and who manages them (admins only). */
export const probeRoutes = ({ add, get, post }: Router, { probes, alerts, now }: Services) => {
  /** When each probe last sent something, valid or not. There are few probes, and only theirs get here. */
  const lastRequest = new Map<string, number>();

  post(
    "/v1/probe/report",
    (c) =>
      Effect.gen(function* () {
        const input = probeReportSchema.safeParse(yield* c.body);
        const probe = probes.authenticate(c.header("authorization"));
        if (!probe) return json({ error: "unauthorized" }, 401);
        if (!input.success) return json({ error: "Invalid report", detail: issueOf(input.error) }, 422);
        return json(probes.report(probe, input.data));
      }),
    {
      limit: LIMITS.reportBytes,
      // Before the body is read, so nobody else can make this server read one.
      admit: (_, header) => {
        const probe = probes.authenticate(header("authorization"));
        if (!probe) return json({ error: "unauthorized" }, 401);
        const wait = (lastRequest.get(probe.id) ?? -Infinity) + LIMITS.minGapMs - now();
        // Longer than the gap: the clock went back.
        if (wait > 0 && wait <= LIMITS.minGapMs)
          return HttpServerResponse.setHeaders(json({ error: "Too many reports" }, 429), {
            "retry-after": String(Math.ceil(wait / 1000)),
          });
        lastRequest.set(probe.id, now());
        return null;
      },
    },
  );

  const read = (c: Ctx) =>
    Effect.map(c.body, (body) => {
      const input = probeInputSchema.safeParse(body);
      if (!input.success) return json({ error: "Invalid probe", detail: issueOf(input.error) }, 400);
      const unknown = alerts.unknownDestination(input.data.destinations);
      if (unknown !== null) return json({ error: "Unknown destination" }, 400);
      if (alerts.hasTracker(input.data.destinations)) return json({ error: "Issue trackers cannot be told about a probe" }, 400);
      c.audit.details = { name: input.data.name, destinations: input.data.destinations };
      return input.data;
    });

  get(
    "/api/probes",
    () =>
      json({ probes: probes.list(), destinations: alerts.destinations.filter((d) => !alerts.hasTracker([d.id])) }).pipe(
        HttpServerResponse.setHeaders(noStore),
      ),
    { guard: "admin" },
  );

  post(
    "/api/probes",
    (c) =>
      Effect.gen(function* () {
        const input = yield* read(c);
        if (HttpServerResponse.isHttpServerResponse(input)) return input;
        const created = probes.create(input, c.principal?.email ?? c.principal?.id ?? null);
        if (!created) return json({ error: `A server can have at most ${LIMITS.probes} probes` }, 409);
        c.audit.target = created.probe.id;
        return json(created, 201).pipe(HttpServerResponse.setHeaders(noStore));
      }),
    { guard: "admin", audit: "probe.create" },
  );

  add(
    "PUT",
    "/api/probes/:id",
    (c) =>
      Effect.gen(function* () {
        const input = yield* read(c);
        if (HttpServerResponse.isHttpServerResponse(input)) return input;
        const probe = probes.update(c.param("id"), input);
        return probe ? json(probe) : json({ error: "not found" }, 404);
      }),
    { guard: "admin", audit: "probe.update" },
  );

  post(
    "/api/probes/:id/credential",
    (c) => {
      const rotated = probes.rotate(c.param("id"));
      if (!rotated) return json({ error: "not found" }, 404);
      c.audit.details = { name: rotated.probe.name };
      return json(rotated).pipe(HttpServerResponse.setHeaders(noStore));
    },
    { guard: "admin", audit: "probe.rotate" },
  );

  add(
    "DELETE",
    "/api/probes/:id",
    (c) => {
      c.audit.details = { name: probes.get(c.param("id"))?.name };
      if (!probes.remove(c.param("id"))) return json({ error: "not found" }, 404);
      lastRequest.delete(c.param("id"));
      return noContent();
    },
    { guard: "admin", audit: "probe.delete" },
  );
};
