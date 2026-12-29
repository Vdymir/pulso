import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { hostOf } from "../monitor-address.ts";
import type { Refusal } from "../monitor-runner.ts";
import { MONITOR_LIMITS, monitorSchema, serviceSchema } from "../monitor-schemas.ts";
import { MonitorProblem, settingsOf } from "../monitors.ts";
import type { Services } from "../services.ts";
import { type Ctx, days, issueOf, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

const REFUSALS: Record<Refusal, readonly [error: string, status: number]> = {
  off: ["Monitoring is off on this server", 409],
  paused: ["The monitor is paused", 409],
  recent: ["It was checked a moment ago", 429],
  busy: ["Too many checks right now. Try again in a minute", 429],
};
const RETRY_AFTER = { "retry-after": String(MONITOR_LIMITS.minGapSeconds) };

/**
 * Services and their monitors (protocol/monitors.md). Everything that changes needs `manage`, because a monitor makes the
 * server send requests to an address that somebody else chose.
 */
export const monitorRoutes = ({ add, requireApp, scoped, report }: Router, { audit, monitors, monitorRunner }: Services) => {
  const notFound = () => json({ error: "not found" }, 404);
  const problem = ({ error, detail, status }: MonitorProblem) => json({ error, ...(detail ? { detail } : {}) }, status);
  const write = (audit: string) => ({ guard: "manage", audit, limit: 10_000 }) as const;
  /** The log keeps the host, which is what matters to review where Pulso connects, and not the whole URL. */
  const describe = (m: { name: string; url: string; intervalSeconds: number; paused: boolean }) => ({
    name: m.name,
    host: hostOf(new URL(m.url)),
    intervalSeconds: m.intervalSeconds,
    paused: m.paused,
  });

  scoped("services", (_c, a) => json(monitors.list(a.id)));
  scoped("monitors/:id", (c, a) => {
    const found = monitors.get(a.id, c.param("id"));
    return found ? json(found) : notFound();
  });

  report("monitors/:id/history", (c, a) => {
    const target = c.query("target");
    const asked = { days: Math.trunc(days(c)) || 30, target: target === undefined ? null : Number(target) };
    const found = monitors.history(a.id, c.param("id"), asked);
    return found ? json(found) : notFound();
  });

  const saveService = (c: Ctx, id: string | undefined, status: number) =>
    Effect.gen(function* () {
      const a = requireApp(c);
      if (!a) return notFound();
      const input = serviceSchema.safeParse(yield* c.body);
      if (!input.success) return json({ error: "Invalid service", detail: issueOf(input.error) ?? null }, 400);
      const saved = monitors.saveService(a.id, input.data, id);
      if (saved instanceof MonitorProblem) return problem(saved);
      c.audit.target = saved.id;
      c.audit.details = { name: saved.name, environment: saved.environment };
      return json(saved, status);
    });
  add("POST", "/api/apps/:appId/services", (c) => saveService(c, undefined, 201), write("service.create"));
  add("PUT", "/api/apps/:appId/services/:id", (c) => saveService(c, c.param("id"), 200), write("service.update"));
  add(
    "DELETE",
    "/api/apps/:appId/services/:id",
    (c) => {
      const removed = monitors.removeService(c.param("appId"), c.param("id"));
      if (!removed) return notFound();
      c.audit.details = { name: removed.name, environment: removed.environment };
      return noContent();
    },
    write("service.delete"),
  );

  const saveMonitor = (
    c: Ctx,
    status: number,
    save: (appId: string, input: ReturnType<typeof monitorSchema.parse>) => ReturnType<typeof monitors.updateMonitor>,
  ) =>
    Effect.gen(function* () {
      const a = requireApp(c);
      if (!a) return notFound();
      const input = monitorSchema.safeParse(yield* c.body);
      if (!input.success) return json({ error: "Invalid monitor", detail: issueOf(input.error) ?? null }, 400);
      const saved = save(a.id, input.data);
      if (saved instanceof MonitorProblem) return problem(saved);
      c.audit.target = saved.monitor.id;
      c.audit.skip = saved.changed.length === 0;
      c.audit.details = { ...describe(saved.monitor), ...(status === 200 ? { changed: saved.changed } : {}) };
      return json(saved.monitor, status);
    });
  add(
    "POST",
    "/api/apps/:appId/services/:id/monitors",
    (c) => saveMonitor(c, 201, (appId, input) => monitors.createMonitor(appId, c.param("id"), input)),
    write("monitor.create"),
  );
  add(
    "PUT",
    "/api/apps/:appId/monitors/:id",
    (c) => saveMonitor(c, 200, (appId, input) => monitors.updateMonitor(appId, c.param("id"), input)),
    write("monitor.update"),
  );
  add(
    "DELETE",
    "/api/apps/:appId/monitors/:id",
    (c) => {
      const removed = monitors.removeMonitor(c.param("appId"), c.param("id"));
      if (!removed) return notFound();
      c.audit.details = describe(removed);
      return noContent();
    },
    write("monitor.delete"),
  );
  add(
    "POST",
    "/api/apps/:appId/monitors/:id/check",
    (c) => {
      const [appId, id] = [c.param("appId"), c.param("id")];
      const row = monitors.row(appId, id);
      if (!row) return notFound();
      const started = monitorRunner.checkNow(row);
      if (typeof started === "string") {
        const [error, status] = REFUSALS[started];
        return json({ error }, status).pipe(HttpServerResponse.setHeaders(status === 429 ? RETRY_AFTER : {}));
      }
      // Now and not at the end: whoever leaves in the middle also made Pulso send a request.
      audit.record({
        action: "monitor.check",
        actor: c.principal,
        appId,
        target: id,
        details: describe(settingsOf(row)),
        client: c.remote,
      });
      return Effect.map(started, () => {
        const found = monitors.get(appId, id);
        return found ? json(found) : notFound();
      });
    },
    { guard: "manage", limit: 10_000 },
  );
};
