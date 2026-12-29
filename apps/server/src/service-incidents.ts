// The incidents of monitored services: when a monitor falls, goes on, recovers or stops being watched
// (protocol/service-incidents.md). monitors.ts calls this in the same transaction as each result, so an incident and the
// state of its monitor never disagree. service-alerts.ts tells people later, and service-incident-report.ts reads them.
//
// Not to be confused with incidents.ts, about the errors of the apps, nor with external-incidents.ts, which people write
// down and which hold back the verdicts about releases. Nothing here touches those.
import { type DB, parse } from "./db.ts";
import type { Maintenance } from "./maintenance.ts";
import { bucketStart, standsForMs } from "./monitor-history.ts";
import type { CheckReason } from "./monitor-reasons.ts";
import type { CheckResult } from "./monitor-schemas.ts";
import { isStale, type MonitorState, staleAfterMs } from "./monitor-state.ts";
import type { MonitorRow } from "./monitors.ts";
import { INCIDENT_LIMITS as LIMITS, type ServiceIncident } from "./service-incident-schemas.ts";
import { DAY, shortId } from "./util.ts";

export type EndReason = NonNullable<ServiceIncident["endReason"]>;
export type Reasons = Partial<Record<CheckReason, number>>;
export type IncidentRow = {
  id: string;
  app_id: string;
  monitor_id: string | null;
  service_id: string | null;
  service: string;
  environment: string;
  monitor: string;
  target: number;
  started_at: number;
  started_exact: number;
  detected_at: number;
  last_ok_at: number | null;
  last_failure_at: number;
  first_reason: CheckReason | null;
  first_status: number | null;
  last_reason: CheckReason | null;
  last_status: number | null;
  failures: number;
  reasons: string;
  in_maintenance: number;
  reopened: number;
  up_ms: number;
  unobserved_ms: number;
  pending_ms: number;
  ended_at: number | null;
  end_reason: EndReason | null;
  acknowledged_at: number | null;
  acknowledged_by: string | null;
};
type Failure = { at: number; reason: CheckReason | null; status: number | null };

/** How long an incident waits for a conclusive check before nobody can say how it ended. */
export const lostAfterMs = (intervalSeconds: number) => Math.max(LIMITS.lostMs, staleAfterMs(intervalSeconds));

export const createServiceIncidents = (db: DB, { maintenance, days }: { maintenance: Maintenance; days: number }) => {
  const q = {
    open: db.prepare("SELECT * FROM service_incidents WHERE monitor_id = ? AND ended_at IS NULL"),
    last: db.prepare(
      "SELECT * FROM service_incidents WHERE monitor_id = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 1",
    ),
    names: db.prepare("SELECT name, environment FROM services WHERE id = ?"),
    target: db.prepare("SELECT target FROM monitor_watch WHERE monitor_id = ?"),
    failures: db.prepare(
      "SELECT at, reason, status FROM monitor_results WHERE monitor_id = ? AND outcome = 'failed' AND at >= ? ORDER BY id",
    ),
    lastOk: db.prepare("SELECT MAX(at) at FROM monitor_results WHERE monitor_id = ? AND outcome = 'ok' AND at < ?"),
    insert: db.prepare(
      `INSERT INTO service_incidents (id, app_id, monitor_id, service_id, service, environment, monitor, target, started_at,
         started_exact, detected_at, last_ok_at, last_failure_at, first_reason, first_status, last_reason, last_status, failures,
         reasons, in_maintenance)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    failed: db.prepare(
      `UPDATE service_incidents SET last_failure_at = MAX(last_failure_at, ?), last_reason = ?, last_status = ?, failures = ?,
         reasons = ?, unobserved_ms = unobserved_ms + pending_ms, pending_ms = 0 WHERE id = ?`,
    ),
    unobserved: db.prepare("UPDATE service_incidents SET pending_ms = pending_ms + ? WHERE id = ?"),
    recover: db.prepare(
      `UPDATE service_incidents SET ended_at = ?, end_reason = 'recovered', unobserved_ms = unobserved_ms + pending_ms,
         pending_ms = 0 WHERE id = ?`,
    ),
    giveUp: db.prepare("UPDATE service_incidents SET ended_at = ?, end_reason = ?, pending_ms = 0 WHERE id = ?"),
    reopen: db.prepare(
      `UPDATE service_incidents SET ended_at = NULL, end_reason = NULL, reopened = reopened + 1, up_ms = up_ms + ? WHERE id = ?`,
    ),
    event: db.prepare("INSERT INTO service_incident_events (incident_id, at, kind, actor, details) VALUES (?, ?, ?, ?, ?)"),
    trim: db.prepare(
      `DELETE FROM service_incident_events WHERE incident_id = ?1 AND kind <> 'note' AND id <= (
         SELECT id FROM service_incident_events WHERE incident_id = ?1 AND kind <> 'note' ORDER BY id DESC LIMIT 1 OFFSET ?2)`,
    ),
  };
  const openOf = (monitorId: string) => q.open.get(monitorId) as IncidentRow | undefined;

  const event = (incidentId: string, at: number, kind: string, actor: string | null = null, details: object | null = null) => {
    q.event.run(incidentId, at, kind, actor, details && JSON.stringify(details));
    q.trim.run(incidentId, LIMITS.changes);
  };

  const count = (failures: readonly Failure[], reasons: Reasons = {}) => {
    const sum = { ...reasons };
    for (const { reason } of failures) if (reason !== null) sum[reason] = (sum[reason] ?? 0) + 1;
    return JSON.stringify(sum);
  };
  const failedAgain = (incident: IncidentRow, failures: readonly Failure[]) => {
    const last = failures.at(-1);
    if (!last) return;
    const reasons = count(failures, parse<Reasons>(incident.reasons) ?? {});
    q.failed.run(last.at, last.reason, last.status, incident.failures + failures.length, reasons, incident.id);
  };

  const begin = (
    monitor: Pick<MonitorRow, "id" | "app_id" | "service_id" | "name">,
    outage: { startedAt: number; exact: boolean; detectedAt: number; failures: number; current?: Failure },
  ) => {
    const { startedAt, exact, detectedAt, current } = outage;
    // Inconclusive results may have pushed the first ones out of the few that a monitor keeps.
    const kept = q.failures.all(monitor.id, startedAt) as Failure[];
    const failures = kept.length > 0 ? kept : current ? [current] : [];
    const [first, last] = [failures[0], failures.at(-1)];
    const service = q.names.get(monitor.service_id) as { name: string; environment: string };
    const target = (q.target.get(monitor.id) as { target: number } | undefined)?.target ?? 1;
    q.insert.run(
      shortId(),
      monitor.app_id,
      monitor.id,
      monitor.service_id,
      service.name,
      service.environment,
      monitor.name,
      target,
      startedAt,
      Number(exact),
      detectedAt,
      (q.lastOk.get(monitor.id, startedAt) as { at: number | null }).at,
      last?.at ?? detectedAt,
      first?.reason ?? null,
      first?.status ?? null,
      last?.reason ?? null,
      last?.status ?? null,
      Math.max(outage.failures, failures.length),
      count(failures),
      Number(maintenance.covers(monitor.id, monitor.service_id, startedAt)),
    );
  };

  /** Ends an incident that nobody saw recover: the last time that a check saw it down is all that is known. */
  const giveUp = (incident: IncidentRow, reason: Exclude<EndReason, "recovered">, at: number) => {
    q.giveUp.run(incident.last_failure_at, reason, incident.id);
    event(incident.id, at, "ended");
  };

  /**
   * One more result of a monitor, already saved, with the monitor as it was before and its new state. Inconclusive ones
   * say nothing: the time without the others is what counts as unobserved.
   */
  const observe = (
    before: MonitorRow,
    state: MonitorState,
    result: CheckResult,
    settings: { intervalSeconds: number; timeoutMs: number },
  ) => {
    if (result.outcome === "inconclusive") return;
    const { at } = result;
    const failure = result.outcome === "failed" ? { at, reason: result.reason, status: result.status } : null;
    const seenAt = before.conclusive_at;
    let open = openOf(before.id);
    if (open && seenAt !== null && at - seenAt > lostAfterMs(settings.intervalSeconds)) {
      giveUp(open, "unobserved", at);
      open = undefined;
    }
    if (open) {
      // Once a success may be the end, the time that follows it is not part of the incident unless it fails again.
      const goesOn = failure !== null || state.successes === 1;
      const from = seenAt === null ? at : seenAt + standsForMs(settings);
      if (goesOn && at > from) {
        q.unobserved.run(at - from, open.id);
        if (isStale({ conclusiveAt: seenAt }, settings.intervalSeconds, at)) event(open.id, at, "unobserved", null, { from });
      }
      if (failure) failedAgain(open, [failure]);
      if (state.state !== "up") return;
      const endedAt = state.streakSince ?? at;
      q.recover.run(endedAt, open.id);
      event(open.id, endedAt, "recovered");
      return;
    }
    if (state.state !== "down" || !failure) return;
    const startedAt = state.streakSince ?? at;
    const last = q.last.get(before.id) as IncidentRow | undefined;
    const target = (q.target.get(before.id) as { target: number } | undefined)?.target ?? 1;
    // `up` until now means that no gap, pause or change of target came between the two falls.
    const upMs = before.state === "up" && last?.end_reason === "recovered" ? startedAt - last.ended_at! : -1;
    if (last && last.target === target && upMs >= 0 && upMs < LIMITS.reopenMs) {
      q.reopen.run(upMs, last.id);
      failedAgain(last, q.failures.all(before.id, startedAt) as Failure[]);
      event(last.id, startedAt, "reopened");
      return;
    }
    begin(before, { startedAt, exact: true, detectedAt: at, failures: state.failures, current: failure });
  };

  /** The monitor is not watched any more, or not for the same thing. Call it before it changes or goes away. */
  const stop = (monitorId: string, reason: "paused" | "target_changed" | "deleted", at: number) => {
    const open = openOf(monitorId);
    if (open) giveUp(open, reason, at);
  };

  /** What goes on shows the name that people see now. What ended keeps the one it had. */
  const rename = (monitorId: string, name: string) =>
    db.prepare("UPDATE service_incidents SET monitor = ? WHERE monitor_id = ? AND ended_at IS NULL").run(name, monitorId);
  const renameService = (serviceId: string, name: string, environment: string) =>
    db
      .prepare("UPDATE service_incidents SET service = ?, environment = ? WHERE service_id = ? AND ended_at IS NULL")
      .run(name, environment, serviceId);

  /** Ends what went without conclusive checks for too long, as when Pulso itself was stopped. */
  const giveUpLost = (at: number) => {
    const rows = db
      .prepare(
        `SELECT i.*, m.conclusive_at seen_at, m.interval_seconds FROM service_incidents i JOIN monitors m ON m.id = i.monitor_id
         WHERE i.ended_at IS NULL AND m.conclusive_at < ?`,
      )
      .all(at - LIMITS.lostMs) as (IncidentRow & { seen_at: number; interval_seconds: number })[];
    for (const row of rows) if (at - row.seen_at > lostAfterMs(row.interval_seconds)) giveUp(row, "unobserved", at);
  };

  /**
   * For monitors from before there were incidents. Fills in when their results in a row began, and opens the incident of
   * those that are down, with the time that is really known. It finds each monitor only once.
   */
  const adopt = (at: number) => {
    const found = db
      .prepare("SELECT * FROM monitors WHERE streak_since IS NULL AND successes + failures > 0")
      .all() as MonitorRow[];
    const results = db.prepare(
      "SELECT at, outcome FROM monitor_results WHERE monitor_id = ? AND outcome <> 'inconclusive' ORDER BY id DESC",
    );
    for (const row of found) {
      const kept = results.all(row.id) as { at: number; outcome: string }[];
      const run = kept.slice(0, row.successes + row.failures);
      const exact = run.length === row.successes + row.failures;
      const since = exact ? run.at(-1)!.at : (row.state_since ?? run.at(-1)?.at ?? row.conclusive_at ?? at);
      db.prepare("UPDATE monitors SET streak_since = ? WHERE id = ?").run(since, row.id);
      const recent = row.conclusive_at !== null && at - row.conclusive_at <= lostAfterMs(row.interval_seconds);
      if (row.state !== "down" || row.paused === 1 || !recent || openOf(row.id)) continue;
      const known = exact && row.failures > 0;
      const detectedAt = row.state_since ?? since;
      begin(row, { startedAt: known ? since : detectedAt, exact: known, detectedAt, failures: row.failures });
    }
    return found.length;
  };

  /** Deletes what ended before the server keeps, or beyond what an app may have. */
  const prune = (at: number) => {
    const cutoff = bucketStart(at, 24) - days * DAY;
    const old = db.prepare("DELETE FROM service_incidents WHERE ended_at < ?").run(cutoff);
    const extra = db
      .prepare(
        `DELETE FROM service_incidents WHERE id IN (SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY app_id ORDER BY started_at DESC) n FROM service_incidents
           WHERE ended_at IS NOT NULL) WHERE n > ?)`,
      )
      .run(LIMITS.kept);
    db.prepare("DELETE FROM certificate_notices WHERE told_at < ?").run(cutoff - 400 * DAY);
    return Number(old.changes) + Number(extra.changes) + maintenance.prune(cutoff);
  };

  return { openOf, event, observe, stop, rename, renameService, giveUpLost, adopt, prune };
};
export type ServiceIncidents = ReturnType<typeof createServiceIncidents>;
