// What people read about service incidents, and the little that they write: who takes care of one, and notes.
import { type DB, parse, tx } from "./db.ts";
import type { Maintenance } from "./maintenance.ts";
import { standsForMs } from "./monitor-history.ts";
import type { MonitorInput } from "./monitor-schemas.ts";
import { isStale } from "./monitor-state.ts";
import {
  INCIDENT_LIMITS as LIMITS,
  type ServiceIncident,
  type ServiceIncidentDetail,
  type TimelineEntry,
} from "./service-incident-schemas.ts";
import type { IncidentRow, Reasons, ServiceIncidents } from "./service-incidents.ts";

/** An incident with what its monitor says now. */
export type WatchedIncident = IncidentRow & {
  m_state: string | null;
  m_failures: number | null;
  m_conclusive_at: number | null;
  m_interval: number | null;
  m_settings: string | null;
};
export const WATCHED = `i.*, m.state m_state, m.failures m_failures, m.conclusive_at m_conclusive_at, m.interval_seconds m_interval,
  m.settings m_settings`;

/** Whether the last checks of an open incident say that it goes on, and not only that nobody saw it end. */
export const isSeenDown = (i: WatchedIncident, at: number) =>
  i.ended_at === null && i.m_state === "down" && !isStale({ conclusiveAt: i.m_conclusive_at }, i.m_interval ?? 0, at);

/** How long checks saw it down, until now if it goes on. What nobody looked at is not in it. */
export const downMsOf = (i: WatchedIncident, at: number) => {
  const settings = parse<MonitorInput>(i.m_settings);
  const seen = (i.m_conclusive_at ?? i.last_failure_at) + (settings ? standsForMs(settings) : 0);
  const until = i.ended_at ?? Math.min(at, seen);
  return Math.max(until - i.started_at - i.up_ms - i.unobserved_ms - i.pending_ms, 0);
};

type EventRow = { id: number; at: number; kind: TimelineEntry["kind"]; actor: string | null; details: string | null };
export type Asked = {
  state: "open" | "ended" | "all";
  monitorId: string | null;
  limit: number;
  before: string | null;
  from: number | null;
  to: number | null;
};

export const createServiceIncidentReport = (
  db: DB,
  deps: { incidents: ServiceIncidents; maintenance: Maintenance; enabled: boolean; now: () => number },
) => {
  const { incidents, maintenance, enabled, now } = deps;
  const from = `FROM service_incidents i LEFT JOIN monitors m ON m.id = i.monitor_id WHERE i.app_id = ?`;
  const q = {
    one: db.prepare(`SELECT ${WATCHED} ${from} AND i.id = ?`),
    open: db.prepare(`SELECT ${WATCHED} ${from} AND i.ended_at IS NULL ORDER BY i.started_at DESC, i.id DESC`),
    ended: db.prepare(
      `SELECT ${WATCHED} ${from} AND i.ended_at IS NOT NULL AND (?2 IS NULL OR i.monitor_id = ?2)
         AND (?3 IS NULL OR (i.started_at, i.id) < (?3, ?4))
         AND (?6 IS NULL OR i.ended_at > ?6) AND (?7 IS NULL OR i.started_at < ?7) ORDER BY i.started_at DESC, i.id DESC LIMIT ?5`,
    ),
    events: db.prepare("SELECT * FROM service_incident_events WHERE incident_id = ? ORDER BY at, id"),
    notices: db.prepare("SELECT * FROM service_incident_notices WHERE incident_id = ? ORDER BY rule_id, destination"),
    delivery: db.prepare("SELECT status FROM alert_deliveries WHERE destination = ? AND dedup_key = ?"),
    notes: db.prepare("SELECT COUNT(*) n FROM service_incident_events WHERE incident_id = ? AND kind = 'note'"),
  };
  const row = (appId: string, id: string) => q.one.get(appId, id) as WatchedIncident | undefined;

  const viewOf = (i: WatchedIncident): ServiceIncident => ({
    id: i.id,
    state: i.ended_at !== null ? "ended" : enabled && isSeenDown(i, now()) ? "down" : "unknown",
    monitorId: i.monitor_id,
    serviceId: i.service_id,
    monitor: i.monitor,
    service: i.service,
    environment: i.environment,
    startedAt: i.started_at,
    startedExact: i.started_exact === 1,
    detectedAt: i.detected_at,
    lastOkAt: i.last_ok_at,
    lastFailureAt: i.last_failure_at,
    endedAt: i.ended_at,
    endReason: i.end_reason,
    downMs: downMsOf(i, now()),
    upMs: i.up_ms,
    unobservedMs: i.unobserved_ms + i.pending_ms,
    reopened: i.reopened,
    failures: i.failures,
    reasons: parse<Reasons>(i.reasons) ?? {},
    first: { reason: i.first_reason, status: i.first_status },
    last: { reason: i.last_reason, status: i.last_status },
    inMaintenance: i.in_maintenance === 1,
    acknowledged: i.acknowledged_at === null ? null : { at: i.acknowledged_at, by: i.acknowledged_by ?? "" },
  });

  /** Every open one, and a page of the ones that ended. An app has at most one open for each monitor. */
  const list = (appId: string, asked: Asked) => {
    const every = q.open.all(appId) as WatchedIncident[];
    const open =
      asked.state === "ended" || asked.before !== null
        ? []
        : every.filter(
            (i) =>
              (asked.monitorId === null || i.monitor_id === asked.monitorId) && (asked.to === null || i.started_at < asked.to),
          );
    const [, startedAt, id] = /^(\d{1,16})\.(.+)$/.exec(asked.before ?? "") ?? [];
    const ended =
      asked.state === "open"
        ? []
        : (q.ended.all(
            appId,
            asked.monitorId,
            startedAt === undefined ? null : Number(startedAt),
            id ?? null,
            asked.limit + 1,
            asked.from,
            asked.to,
          ) as WatchedIncident[]);
    const page = ended.slice(0, asked.limit);
    const last = page.at(-1);
    return {
      open: every.length,
      incidents: [...open, ...page].map(viewOf),
      next: ended.length > page.length && last ? `${last.started_at}.${last.id}` : null,
    };
  };

  const noticesOf = (id: string): ServiceIncidentDetail["notices"] =>
    (
      q.notices.all(id) as {
        rule_id: string;
        destination: string;
        stage: "down" | "recovered" | "ended";
        key: string | null;
        heard: number;
        told_at: number;
        reminders: number;
      }[]
    ).map((n) => {
      const status =
        n.key === null
          ? undefined
          : (q.delivery.get(n.destination, `${n.rule_id}:${n.key}`) as { status: string } | undefined)?.status;
      const isDown = n.stage === "down";
      const down =
        n.heard === 1 || (isDown && status === "sent") ? "sent" : isDown && status === "pending" ? "pending" : "failed";
      return { ruleId: n.rule_id, destination: n.destination, stage: n.stage, at: n.told_at, reminders: n.reminders, down };
    });

  const get = (appId: string, id: string): ServiceIncidentDetail | null => {
    const found = row(appId, id);
    if (!found) return null;
    const timeline = (q.events.all(id) as EventRow[]).map((e): TimelineEntry => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      by: e.actor,
      ...parse<{ text?: string; from?: number }>(e.details),
    }));
    const until = found.ended_at ?? now();
    return {
      incident: viewOf(found),
      timeline,
      maintenance: maintenance.during(appId, found.monitor_id, found.service_id, found.started_at, until + 1),
      notices: noticesOf(id),
    };
  };

  /**
   * Says who takes care of an open incident, or takes it back. The first one stays: when two people press the button at
   * once, the second sees the name of the first. Null when there is no such incident.
   */
  const acknowledge = (appId: string, id: string, by: string, takes: boolean): { changed: boolean; ended: boolean } | null =>
    tx(db, () => {
      const found = row(appId, id);
      if (!found) return null;
      if (found.ended_at !== null) return { changed: false, ended: true };
      if ((found.acknowledged_at === null) !== takes) return { changed: false, ended: false };
      db.prepare("UPDATE service_incidents SET acknowledged_at = ?, acknowledged_by = ? WHERE id = ?").run(
        takes ? now() : null,
        takes ? by : null,
        id,
      );
      incidents.event(id, now(), takes ? "acknowledged" : "unacknowledged", by);
      return { changed: true, ended: false };
    });

  /** Notes are only added or deleted, so that two people never overwrite each other. */
  const addNote = (appId: string, id: string, text: string, by: string) =>
    tx(db, () => {
      if (!row(appId, id)) return "not found" as const;
      if (Number((q.notes.get(id) as { n: number }).n) >= LIMITS.notes) return "full" as const;
      incidents.event(id, now(), "note", by, { text });
      return "added" as const;
    });
  const removeNote = (appId: string, id: string, noteId: number) =>
    row(appId, id) !== undefined &&
    Number(
      db.prepare("DELETE FROM service_incident_events WHERE incident_id = ? AND id = ? AND kind = 'note'").run(id, noteId)
        .changes,
    ) > 0;

  return {
    list,
    get,
    acknowledge,
    addNote,
    removeNote,
  };
};
export type ServiceIncidentReport = ReturnType<typeof createServiceIncidentReport>;
