// Services of an app by environment, and the HTTP monitors that watch them (protocol/monitors.md). This file stores them.
// monitor-runner.ts does the checks.
import { type DB, parse, tx } from "./db.ts";
import type { Destinations } from "./monitor-address.ts";
import { type CheckedCertificate, createMonitorCertificates } from "./monitor-certificates.ts";
import type { Maintenance } from "./maintenance.ts";
import type { MonitorHistory } from "./monitor-history.ts";
import { createHistoryReport } from "./monitor-history-report.ts";
import type { CertificateProblem } from "./monitor-history-schemas.ts";
import {
  type CheckReason,
  type CheckResult,
  MONITOR_LIMITS as LIMITS,
  type MonitorInput,
  type MonitorView,
  type ServiceInput,
} from "./monitor-schemas.ts";
import { type MonitorState, nextState, shownState, UNKNOWN } from "./monitor-state.ts";
import type { ServiceIncidents } from "./service-incidents.ts";
import { shortId } from "./util.ts";

type ServiceRow = {
  id: string;
  app_id: string;
  environment: string;
  name: string;
  created_at: number;
  updated_at: number;
};
export type MonitorRow = {
  id: string;
  app_id: string;
  service_id: string;
  name: string;
  settings: string;
  interval_seconds: number;
  paused: number;
  revision: number;
  next_check_at: number;
  started_at: number | null;
  claimed_until: number | null;
  state: MonitorState["state"];
  state_since: number | null;
  successes: number;
  failures: number;
  conclusive_at: number | null;
  streak_since: number | null;
  created_at: number;
  updated_at: number;
};
type ResultRow = {
  at: number;
  outcome: CheckResult["outcome"];
  reason: CheckReason | null;
  status: number | null;
  duration_ms: number | null;
};

export class MonitorProblem {
  readonly error: string;
  readonly status: 400 | 404 | 409;
  readonly detail: string | undefined;
  constructor(error: string, status: 400 | 404 | 409, detail?: string) {
    this.error = error;
    this.status = status;
    this.detail = detail;
  }
}

const serviceOf = (row: ServiceRow) => ({
  id: row.id,
  name: row.name,
  environment: row.environment,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
const resultOf = (row: ResultRow): CheckResult => ({
  at: row.at,
  outcome: row.outcome,
  reason: row.reason,
  status: row.status,
  durationMs: row.duration_ms,
});
const stateOf = (row: MonitorRow): MonitorState => ({
  state: row.state,
  since: row.state_since,
  successes: row.successes,
  failures: row.failures,
  conclusiveAt: row.conclusive_at,
  streakSince: row.streak_since,
});
export const settingsOf = (row: MonitorRow) => parse<MonitorInput>(row.settings)!;

/** What a change of makes earlier results speak about something else. */
const TARGET = ["url", "method", "timeoutMs", "expectedStatus", "expectedText", "maxRedirects"] as const;
/** Requests per minute that a monitor may need, with every redirect that it follows. */
const load = (m: MonitorInput) => (m.paused ? 0 : (60 / m.intervalSeconds) * (1 + m.maxRedirects));

export interface MonitorsOptions {
  readonly destinations: Destinations;
  /** False when whoever runs the server turned monitoring off. */
  readonly enabled: boolean;
  readonly now: () => number;
  readonly history: MonitorHistory;
  readonly incidents: ServiceIncidents;
  readonly maintenance: Maintenance;
}

export const createMonitors = (db: DB, { destinations, enabled, now, history, incidents, maintenance }: MonitorsOptions) => {
  const certificates = createMonitorCertificates(db);
  const report = createHistoryReport(db, history);
  const q = {
    services: db.prepare("SELECT * FROM services WHERE app_id = ? ORDER BY environment, name"),
    service: db.prepare("SELECT * FROM services WHERE app_id = ? AND id = ?"),
    namesake: db.prepare("SELECT id FROM services WHERE app_id = ? AND environment = ? AND name = ?"),
    monitors: db.prepare("SELECT * FROM monitors WHERE app_id = ? ORDER BY name"),
    monitor: db.prepare("SELECT * FROM monitors WHERE app_id = ? AND id = ?"),
    monitorNamesake: db.prepare("SELECT id FROM monitors WHERE service_id = ? AND name = ?"),
    active: db.prepare("SELECT * FROM monitors WHERE paused = 0"),
    results: db.prepare("SELECT * FROM monitor_results WHERE monitor_id = ? ORDER BY id DESC LIMIT ?"),
  };
  const service = (appId: string, id: string) => q.service.get(appId, id) as ServiceRow | undefined;
  const monitor = (appId: string, id: string) => q.monitor.get(appId, id) as MonitorRow | undefined;
  const results = (id: string, limit: number) => (q.results.all(id, limit) as ResultRow[]).map(resultOf);

  const viewOf = (row: MonitorRow, last = results(row.id, 1)[0] ?? null): MonitorView => {
    const settings = settingsOf(row);
    const paused = row.paused === 1;
    const incident = incidents.openOf(row.id);
    return {
      id: row.id,
      ...settings,
      ...shownState(stateOf(row), { paused, enabled, last }, row.interval_seconds, now()),
      successes: row.successes,
      failures: row.failures,
      checkedAt: last?.at ?? null,
      nextCheckAt: paused || !enabled ? null : row.next_check_at,
      lastResult: last,
      certificate: certificates.view(row.id, now()),
      incident: incident
        ? { id: incident.id, startedAt: incident.started_at, acknowledged: incident.acknowledged_at !== null }
        : null,
      maintenanceUntil: maintenance.until(row.id, row.service_id, now()),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };

  const list = (appId: string) => {
    const rows = q.monitors.all(appId) as MonitorRow[];
    return {
      monitoring: {
        enabled,
        limits: {
          services: LIMITS.servicesPerApp,
          monitors: LIMITS.monitorsPerApp,
          minIntervalSeconds: LIMITS.minIntervalSeconds,
          maxTimeoutMs: LIMITS.maxTimeoutMs,
        },
      },
      services: (q.services.all(appId) as ServiceRow[]).map((s) => ({
        ...serviceOf(s),
        monitors: rows.filter((m) => m.service_id === s.id).map((m) => viewOf(m)),
      })),
    };
  };

  const get = (appId: string, id: string) => {
    const row = monitor(appId, id);
    if (!row) return null;
    const recent = results(id, LIMITS.results);
    return {
      service: serviceOf(service(appId, row.service_id)!),
      monitor: viewOf(row, recent[0] ?? null),
      results: recent,
    };
  };

  const notFound = () => new MonitorProblem("not found", 404);

  /** Creates a service, or changes the one with this ID. */
  const saveService = (appId: string, input: ServiceInput, id?: string) =>
    tx(db, () => {
      if (id !== undefined && !service(appId, id)) return notFound();
      const taken = q.namesake.get(appId, input.environment, input.name) as { id: string } | undefined;
      if (taken && taken.id !== id) return new MonitorProblem("A service with that name already exists in that environment", 409);
      if (id === undefined && q.services.all(appId).length >= LIMITS.servicesPerApp)
        return new MonitorProblem(`An app can have at most ${LIMITS.servicesPerApp} services`, 409);
      const saved = id ?? shortId();
      db.prepare(
        `INSERT INTO services (id, app_id, environment, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET environment = excluded.environment, name = excluded.name, updated_at = excluded.updated_at`,
      ).run(saved, appId, input.environment, input.name, now(), now());
      incidents.renameService(saved, input.name, input.environment);
      return serviceOf(service(appId, saved)!);
    });

  const removeService = (appId: string, id: string) =>
    tx(db, () => {
      const row = service(appId, id);
      if (!row) return null;
      for (const m of q.monitors.all(appId) as MonitorRow[]) if (m.service_id === id) incidents.stop(m.id, "deleted", now());
      db.prepare("DELETE FROM services WHERE app_id = ? AND id = ?").run(appId, id);
      return serviceOf(row);
    });

  /** Why a monitor cannot be saved like this, or null. */
  const refusal = (appId: string, serviceId: string, input: MonitorInput, before?: MonitorRow) => {
    if (!destinations.mayPermit(new URL(input.url)))
      return new MonitorProblem("Pulso cannot monitor that address", 400, "url: the address or its port is not allowed");
    const taken = q.monitorNamesake.get(serviceId, input.name) as { id: string } | undefined;
    if (taken && taken.id !== before?.id)
      return new MonitorProblem("A monitor with that name already exists in that service", 409);
    if (!before && q.monitors.all(appId).length >= LIMITS.monitorsPerApp)
      return new MonitorProblem(`An app can have at most ${LIMITS.monitorsPerApp} monitors`, 409);
    const others = (q.active.all() as MonitorRow[]).filter((row) => row.id !== before?.id).map(settingsOf);
    const planned = others.reduce((sum, m) => sum + load(m), load(input));
    const grows = load(input) > (before ? load(settingsOf(before)) : 0);
    return grows && planned > LIMITS.requestsPerMinute
      ? new MonitorProblem("This server has no room for more checks. Use a longer interval", 409)
      : null;
  };
  /** Soon, but never sooner after the last check than the gap allows, so that saving again and again asks nothing more. */
  const soon = (startedAt: number | null) => Math.max(now(), (startedAt ?? 0) + LIMITS.minGapSeconds * 1000);

  const createMonitor = (appId: string, serviceId: string, input: MonitorInput) =>
    tx(db, () => {
      if (!service(appId, serviceId)) return notFound();
      const refused = refusal(appId, serviceId, input);
      if (refused) return refused;
      const id = shortId();
      db.prepare(
        `INSERT INTO monitors (id, app_id, service_id, name, settings, interval_seconds, paused, next_check_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        appId,
        serviceId,
        input.name,
        JSON.stringify(input),
        input.intervalSeconds,
        Number(input.paused),
        soon(null),
        now(),
        now(),
      );
      history.begin(id, now(), input.paused);
      return { monitor: viewOf(monitor(appId, id)!), changed: Object.keys(input) as (keyof MonitorInput)[] };
    });

  const updateMonitor = (appId: string, id: string, input: MonitorInput) =>
    tx(db, () => {
      const before = monitor(appId, id);
      if (!before) return notFound();
      const refused = refusal(appId, before.service_id, input, before);
      if (refused) return refused;
      const old = settingsOf(before);
      const changed = (Object.keys(input) as (keyof MonitorInput)[]).filter(
        (key) => JSON.stringify(input[key]) !== JSON.stringify(old[key]),
      );
      if (changed.length === 0) return { monitor: viewOf(before), changed };
      const retarget = TARGET.some((key) => changed.includes(key));
      const resumed = old.paused && !input.paused;
      const next = retarget || resumed || changed.includes("intervalSeconds") ? soon(before.started_at) : before.next_check_at;
      db.prepare(
        `UPDATE monitors SET name = ?, settings = ?, interval_seconds = ?, paused = ?, next_check_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(input.name, JSON.stringify(input), input.intervalSeconds, Number(input.paused), next, now(), id);
      // The check that may be running now asked for something else, or before a pause. It no longer counts.
      if (retarget || old.paused !== input.paused) db.prepare("UPDATE monitors SET revision = revision + 1 WHERE id = ?").run(id);
      if (retarget || old.paused !== input.paused) history.close(id, now());
      // Nobody will see this incident recover: what is watched from now on is something else, or nothing.
      if (retarget || input.paused) incidents.stop(id, retarget ? "target_changed" : "paused", now());
      if (changed.includes("name")) incidents.rename(id, input.name);
      if (retarget) {
        const fields = TARGET.filter((key) => changed.includes(key));
        db.prepare("DELETE FROM monitor_results WHERE monitor_id = ?").run(id);
        certificates.forget(id);
        history.retarget(id, now(), fields);
      }
      if (changed.includes("intervalSeconds")) {
        const [fromSeconds, toSeconds] = [old.intervalSeconds, input.intervalSeconds];
        history.change(id, now(), { kind: "interval", fromSeconds, toSeconds });
      }
      if (old.paused !== input.paused) history.change(id, now(), { kind: input.paused ? "paused" : "resumed" });
      if (retarget || resumed) saveState(id, UNKNOWN);
      return { monitor: viewOf(monitor(appId, id)!), changed };
    });

  const saveState = (id: string, s: MonitorState) =>
    db
      .prepare(
        "UPDATE monitors SET state = ?, state_since = ?, successes = ?, failures = ?, conclusive_at = ?, streak_since = ? WHERE id = ?",
      )
      .run(s.state, s.since, s.successes, s.failures, s.conclusiveAt, s.streakSince, id);

  const removeMonitor = (appId: string, id: string) =>
    tx(db, () => {
      const row = monitor(appId, id);
      if (!row) return null;
      incidents.stop(id, "deleted", now());
      db.prepare("DELETE FROM monitors WHERE app_id = ? AND id = ?").run(appId, id);
      return viewOf(row, null);
    });

  /** Keeps a result with what it adds to the history and the certificate that it saw, unless the monitor changed, was paused or was deleted while it was being checked. */
  const record = (row: MonitorRow, claim: string, result: CheckResult, certificate: CheckedCertificate | null) =>
    tx(db, () => {
      const current = db
        .prepare("SELECT * FROM monitors WHERE id = ? AND claim = ? AND revision = ? AND paused = 0")
        .get(row.id, claim, row.revision) as MonitorRow | undefined;
      if (!current) return false;
      const settings = settingsOf(current);
      const state = nextState(stateOf(current), result, settings);
      saveState(row.id, state);
      // Where the state changes is only here. It also becomes unknown as time passes, which nothing writes down.
      if (state.state !== current.state)
        history.change(row.id, result.at, { kind: "state", from: current.state, to: state.state });
      history.record(row.id, result, settings);
      if (certificate) certificates.record(row.id, certificate, result.at);
      db.prepare(
        "INSERT INTO monitor_results (app_id, monitor_id, at, outcome, reason, status, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(row.app_id, row.id, result.at, result.outcome, result.reason, result.status, result.durationMs);
      db.prepare(
        `DELETE FROM monitor_results WHERE monitor_id = ?1 AND id <= (
           SELECT id FROM monitor_results WHERE monitor_id = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)`,
      ).run(row.id, LIMITS.results);
      incidents.observe(current, state, result, settings);
      return true;
    });

  /** What happened to a monitor over some days. Null when there is no such monitor or target. */
  const historyOf = (appId: string, id: string, asked: { days: number; target: number | null }) => {
    const row = monitor(appId, id);
    return row ? report({ id, paused: row.paused === 1 }, asked, now()) : null;
  };

  return {
    enabled,
    list,
    get,
    history: historyOf,
    mayInspect: (id: string, problem: CertificateProblem) => certificates.mayInspect(id, problem, now()),
    row: monitor,
    saveService,
    removeService,
    createMonitor,
    updateMonitor,
    removeMonitor,
    record,
  };
};
export type Monitors = ReturnType<typeof createMonitors>;
