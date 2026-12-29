// What joins a service to the telemetry of the apps: the requests that go to it and what people do through it
// (protocol/incident-impact.md). People choose it or, for the requests, the hosts of its monitors say it. A similar name
// never does.
import { type DB, parse, tx } from "./db.ts";
import { MonitorProblem } from "./monitors.ts";
import type { MonitorInput } from "./monitor-schemas.ts";
import {
  type ServiceFlow,
  type ServiceRequest,
  type ServiceTelemetry,
  type ServiceTelemetryInput,
  TELEMETRY_LIMITS as LIMITS,
} from "./service-telemetry-schemas.ts";
import { DAY } from "./util.ts";

export const SERVICE_TELEMETRY_SCHEMA = `
-- Which requests of the apps go to a service and what people do through it, as JSON. Without a row, the hosts of its
-- monitors are used.
CREATE TABLE IF NOT EXISTS service_telemetry (
  service_id TEXT PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
  settings TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

type Settings = { requests: ServiceRequest[]; flows: ServiceFlow[] };
type Service = { id: string; name: string; environment: string };

/** SDKs keep hosts as the app wrote them. Case, default ports and the final dot do not make another host. */
export const plainHost = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/:(?:80|443)$/, "")
    .replace(/\.(?=:|$)/, "");
export const matcherOf = (requests: readonly ServiceRequest[]) => {
  const rules = requests.map(({ host, path }) => ({
    host: host === null ? "" : plainHost(host),
    path: path === null || path === "/" ? null : path.replace(/\/+$/, ""),
  }));
  return (host: string, path: string) =>
    rules.some((r) => r.host === host && (r.path === null || path === r.path || path.startsWith(`${r.path}/`)));
};

export const createServiceTelemetry = (db: DB, now: () => number) => {
  const q = {
    service: db.prepare("SELECT id, name, environment FROM services WHERE app_id = ? AND id = ?"),
    services: db.prepare("SELECT id, name FROM services WHERE app_id = ? AND environment = ? AND id <> ? ORDER BY name"),
    row: db.prepare("SELECT settings, revision, updated_at FROM service_telemetry WHERE service_id = ?"),
    monitors: db.prepare("SELECT settings FROM monitors WHERE service_id = ? ORDER BY name"),
    seen: db.prepare(
      `SELECT host, COUNT(*) requests FROM (
         SELECT json_extract(attrs, '$.host') host, environment FROM perf
         WHERE app_id = ? AND name = 'http.request' AND ts >= ? ORDER BY ts DESC LIMIT ${LIMITS.seenRows})
       WHERE environment = ? OR environment IS NULL GROUP BY host`,
    ),
  };
  const rowOf = (id: string) => q.row.get(id) as { settings: string; revision: number; updated_at: number } | undefined;
  const settingsOf = (id: string): Settings => parse<Settings>(rowOf(id)?.settings) ?? { requests: [], flows: [] };

  /** The requests that are used for a service, and where they come from. */
  const requestsOf = (id: string): ServiceTelemetry["used"] => {
    const { requests } = settingsOf(id);
    if (requests.length > 0) return { source: "configured", requests };
    const rows = q.monitors.all(id) as { settings: string }[];
    const hosts = new Set(rows.map((m) => plainHost(new URL(parse<MonitorInput>(m.settings)!.url).host)));
    return { source: hosts.size > 0 ? "monitors" : "none", requests: [...hosts].map((host) => ({ host, path: null })) };
  };

  const overlap = (a: ServiceRequest, b: ServiceRequest) => {
    const [x, y] = [a, b].map(({ host, path }) => ({
      host: host && plainHost(host),
      path: `${path ?? ""}/`.replace(/\/+$/, "/"),
    }));
    return x!.host === y!.host && (x!.path.startsWith(y!.path) || y!.path.startsWith(x!.path));
  };
  /** Names of the other services of the environment that some of these requests may also go to. */
  const sharedWith = (appId: string, service: Service, requests: readonly ServiceRequest[]) =>
    (q.services.all(appId, service.environment, service.id) as { id: string; name: string }[])
      .filter((other) => requestsOf(other.id).requests.some((b) => requests.some((a) => overlap(a, b))))
      .map((other) => other.name);

  /** What is used to join a service. Null when it was deleted. */
  const join = (appId: string, serviceId: string | null) => {
    const service = serviceId === null ? undefined : (q.service.get(appId, serviceId) as Service | undefined);
    if (!service) return null;
    const used = requestsOf(service.id);
    return { ...used, sharedWith: sharedWith(appId, service, used.requests), flows: settingsOf(service.id).flows };
  };

  const get = (appId: string, serviceId: string): ServiceTelemetry | null => {
    const service = q.service.get(appId, serviceId) as Service | undefined;
    if (!service) return null;
    const row = rowOf(serviceId);
    const used = requestsOf(serviceId);
    const seen = new Map<string | null, number>();
    for (const x of q.seen.all(appId, now() - LIMITS.seenDays * DAY, service.environment) as {
      host: unknown;
      requests: number;
    }[]) {
      const host = typeof x.host === "string" && x.host !== "" ? plainHost(x.host) : null;
      seen.set(host, (seen.get(host) ?? 0) + x.requests);
    }
    return {
      service: { id: service.id, name: service.name, environment: service.environment },
      ...settingsOf(serviceId),
      revision: row?.revision ?? 0,
      updatedAt: row?.updated_at ?? null,
      used,
      sharedWith: sharedWith(appId, service, used.requests),
      seen: [...seen]
        .map(([host, requests]) => ({ host, requests }))
        .sort((a, b) => b.requests - a.requests || (a.host ?? "").localeCompare(b.host ?? ""))
        .slice(0, LIMITS.seenHosts),
    };
  };

  const save = (appId: string, serviceId: string, { revision, ...settings }: ServiceTelemetryInput) =>
    tx(db, () => {
      const service = q.service.get(appId, serviceId) as Service | undefined;
      if (!service) return new MonitorProblem("not found", 404);
      const before = rowOf(serviceId);
      if ((before?.revision ?? 0) !== revision) return new MonitorProblem("Someone changed that service meanwhile", 409);
      const text = JSON.stringify(settings);
      const changed = text !== (before?.settings ?? JSON.stringify({ requests: [], flows: [] }));
      if (changed)
        db.prepare(
          `INSERT INTO service_telemetry (service_id, settings, revision, updated_at) VALUES (?, ?, 1, ?)
           ON CONFLICT (service_id) DO UPDATE SET settings = excluded.settings, revision = revision + 1,
             updated_at = excluded.updated_at`,
        ).run(serviceId, text, now());
      return { service, changed };
    });

  return { get, save, join };
};
export type ServiceTelemetryStore = ReturnType<typeof createServiceTelemetry>;
