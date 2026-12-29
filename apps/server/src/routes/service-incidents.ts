import { Effect } from "effect";
import type { Principal } from "../access.ts";
import { MonitorProblem } from "../monitors.ts";
import {
  INCIDENT_LIMITS,
  maintenanceChangeSchema,
  maintenanceWindowSchema,
  serviceIncidentNoteSchema,
} from "../service-incident-schemas.ts";
import type { MaintenanceView } from "../service-incident-schemas.ts";
import type { Services } from "../services.ts";
import { type Ctx, issueOf, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

const notFound = () => json({ error: "not found" }, 404);
const nameOf = (p: Principal | null) => (p?.name ?? "?").slice(0, 100);
/** Null when it is not given, and not a number when it is not a time. */
const timeOf = (value: string | undefined) => (value === undefined ? null : /^\d{1,16}$/.test(value) ? Number(value) : NaN);
const STATES = ["open", "ended", "all"] as const;

/**
 * Incidents of the monitored services and their maintenance (protocol/service-incidents.md). Whoever can write takes care
 * of an incident. Maintenance keeps people from being notified, so it takes `manage`, like the alert rules.
 */
export const serviceIncidentRoutes = (
  { add, requireApp, scoped }: Router,
  { maintenance, serviceIncidentReport: report }: Services,
) => {
  scoped("service-incidents", (c, a) => {
    const state = STATES.find((x) => x === (c.query("state") ?? "all"));
    if (!state) return json({ error: "Invalid state", detail: "state: use open, ended or all" }, 400);
    const limit = Math.min(Math.max(Math.trunc(Number(c.query("limit") ?? 20)) || 20, 1), INCIDENT_LIMITS.page / 2);
    const [monitorId, before] = [c.query("monitor") ?? null, c.query("before") ?? null];
    const [from, to] = [timeOf(c.query("from")), timeOf(c.query("to"))];
    if (Number.isNaN(from) || Number.isNaN(to))
      return json({ error: "Invalid period", detail: "from and to: use Unix milliseconds" }, 400);
    return json(report.list(a.id, { state, monitorId, limit, before, from, to }));
  });
  const show = (appId: string, id: string) => {
    const found = report.get(appId, id);
    return found ? json(found) : notFound();
  };
  scoped("service-incidents/:id", (c, a) => show(a.id, c.param("id")));

  /** What the log says of an incident: never the text of a note. */
  const describe = (appId: string, id: string) => {
    const incident = report.get(appId, id)?.incident;
    return { name: incident?.monitor, service: incident?.service, environment: incident?.environment };
  };
  const acknowledge = (takes: boolean) => (c: Ctx) => {
    const [appId, id] = [c.param("appId"), c.param("id")];
    const done = report.acknowledge(appId, id, nameOf(c.principal), takes);
    if (!done) return notFound();
    if (done.ended) return json({ error: "That incident already ended" }, 409);
    c.audit.skip = !done.changed;
    c.audit.details = describe(appId, id);
    return show(appId, id);
  };
  const path = "/api/apps/:appId/service-incidents/:id" as const;
  add("PUT", `${path}/acknowledgement`, acknowledge(true), { audit: "service_incident.acknowledge", limit: 1_000 });
  add("DELETE", `${path}/acknowledgement`, acknowledge(false), { audit: "service_incident.unacknowledge", limit: 1_000 });
  add(
    "POST",
    `${path}/notes`,
    (c) =>
      Effect.gen(function* () {
        const [appId, id] = [c.param("appId"), c.param("id")];
        const input = serviceIncidentNoteSchema.safeParse(yield* c.body);
        if (!input.success) return json({ error: "Invalid note", detail: issueOf(input.error) ?? null }, 400);
        const done = report.addNote(appId, id, input.data.text, nameOf(c.principal));
        if (done === "not found") return notFound();
        if (done === "full") return json({ error: `An incident can have at most ${INCIDENT_LIMITS.notes} notes` }, 409);
        c.audit.details = describe(appId, id);
        return json(report.get(appId, id), 201);
      }),
    { audit: "service_incident.note", limit: 10_000 },
  );
  add(
    "DELETE",
    `${path}/notes/:noteId`,
    (c) => {
      const [appId, id] = [c.param("appId"), c.param("id")];
      if (!report.removeNote(appId, id, Number(c.param("noteId")))) return notFound();
      c.audit.target = id;
      c.audit.details = describe(appId, id);
      return show(appId, id);
    },
    { audit: "service_incident.note_delete" },
  );

  // ───────── Maintenance ─────────

  const problem = ({ error, detail, status }: MonitorProblem) => json({ error, ...(detail ? { detail } : {}) }, status);
  const auditOf = (w: MaintenanceView) => ({
    name: w.monitor?.name ?? w.service.name,
    service: w.service.name,
    environment: w.service.environment,
    startsAt: w.startsAt,
    endsAt: w.endsAt,
  });
  const invalid = (detail: string | undefined) => json({ error: "Invalid maintenance", detail: detail ?? null }, 400);
  const write = (audit: string) => ({ guard: "manage", audit, limit: 10_000 }) as const;

  scoped("maintenance", (_c, a) => json({ windows: maintenance.list(a.id) }));
  add(
    "POST",
    "/api/apps/:appId/maintenance",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const input = maintenanceWindowSchema.safeParse(yield* c.body);
        if (!input.success) return invalid(issueOf(input.error));
        const saved = maintenance.create(a.id, input.data, nameOf(c.principal));
        if (saved instanceof MonitorProblem) return problem(saved);
        c.audit.target = saved.id;
        c.audit.details = auditOf(saved);
        return json(saved, 201);
      }),
    write("maintenance.create"),
  );
  add(
    "PUT",
    "/api/apps/:appId/maintenance/:id",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const input = maintenanceChangeSchema.safeParse(yield* c.body);
        if (!input.success) return invalid(issueOf(input.error));
        const saved = maintenance.change(a.id, c.param("id"), input.data);
        if (saved instanceof MonitorProblem) return problem(saved);
        c.audit.details = auditOf(saved);
        return json(saved);
      }),
    write("maintenance.update"),
  );
  add(
    "DELETE",
    "/api/apps/:appId/maintenance/:id",
    (c) => {
      const done = maintenance.finish(c.param("appId"), c.param("id"));
      if (done instanceof MonitorProblem) return problem(done);
      c.audit.details = auditOf(done.window);
      return done.deleted ? noContent() : json(done.window);
    },
    write("maintenance.end"),
  );
};
