// Maintenance windows (protocol/service-incidents.md): when people work on a service, its monitors are still checked and
// its incidents are still written down, but nobody is notified until the window ends.
import type { DB } from "./db.ts";
import { MonitorProblem } from "./monitors.ts";
import {
  INCIDENT_LIMITS as LIMITS,
  type MaintenanceChange,
  type MaintenanceInput,
  type MaintenanceView,
} from "./service-incident-schemas.ts";
import { shortId } from "./util.ts";

type WindowRow = {
  id: string;
  service_id: string;
  monitor_id: string | null;
  starts_at: number;
  ends_at: number;
  note: string | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  revision: number;
  monitor: string | null;
  service: string;
  environment: string;
};

/** A start this far in the past is a clock that is a little slow, and not somebody rewriting what happened. */
const LATE_MS = 60_000;
/** Windows that ended, by app. */
const KEPT = 500;

export const createMaintenance = (db: DB, now: () => number) => {
  const select = `SELECT w.id, s.id service_id, w.monitor_id, w.starts_at, w.ends_at, w.note, w.created_by, w.created_at,
      w.updated_at, w.revision, m.name monitor, s.name service, s.environment
    FROM maintenance_windows w LEFT JOIN monitors m ON m.id = w.monitor_id
    JOIN services s ON s.id = COALESCE(w.service_id, m.service_id) WHERE w.app_id = ?`;
  const q = {
    one: db.prepare(`${select} AND w.id = ?`),
    current: db.prepare(`${select} AND w.ends_at > ? ORDER BY w.starts_at, w.id`),
    ended: db.prepare(`${select} AND w.ends_at <= ? ORDER BY w.ends_at DESC, w.id LIMIT ?`),
    during: db.prepare(
      `${select} AND (w.monitor_id = ? OR w.service_id = ?) AND w.starts_at < ? AND w.ends_at > ? ORDER BY w.starts_at DESC LIMIT 20`,
    ),
    active: db.prepare(
      `SELECT MAX(ends_at) until FROM maintenance_windows
       WHERE (monitor_id = ?1 OR service_id = ?2) AND starts_at <= ?3 AND ends_at > ?3`,
    ),
    lastEnd: db.prepare(
      "SELECT MAX(ends_at) at FROM maintenance_windows WHERE (monitor_id = ?1 OR service_id = ?2) AND ends_at <= ?3",
    ),
  };
  const viewOf = (w: WindowRow): MaintenanceView => ({
    id: w.id,
    state: now() < w.starts_at ? "planned" : now() < w.ends_at ? "active" : "ended",
    monitor: w.monitor_id === null ? null : { id: w.monitor_id, name: w.monitor ?? "" },
    service: { id: w.service_id, name: w.service, environment: w.environment },
    startsAt: w.starts_at,
    endsAt: w.ends_at,
    note: w.note,
    createdBy: w.created_by,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
    revision: w.revision,
  });
  const get = (appId: string, id: string) => {
    const row = q.one.get(appId, id) as WindowRow | undefined;
    return row ? viewOf(row) : null;
  };

  /** Until when some window covers the monitor at that moment, or null. */
  const until = (monitorId: string, serviceId: string, at: number) =>
    (q.active.get(monitorId, serviceId, at) as { until: number | null }).until;

  const wrongTimes = (startsAt: number, endsAt: number) => {
    const invalid = (detail: string) => new MonitorProblem("Invalid maintenance", 400, detail);
    if (endsAt <= startsAt) return invalid("endsAt: it must be after the start");
    if (endsAt - startsAt > LIMITS.windowMs) return invalid("endsAt: a window lasts at most 14 days");
    if (startsAt > now() + LIMITS.aheadMs) return invalid("startsAt: at most a year ahead");
    return null;
  };

  const create = (appId: string, input: MaintenanceInput, by: string | null) => {
    const { serviceId, monitorId, note, endsAt } = input;
    const table = monitorId === null ? "services" : "monitors";
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE app_id = ? AND id = ?`).get(appId, monitorId ?? serviceId))
      return new MonitorProblem("not found", 404);
    if (input.startsAt !== null && input.startsAt < now() - LATE_MS)
      return new MonitorProblem("Invalid maintenance", 400, "startsAt: it cannot be in the past");
    const startsAt = Math.max(input.startsAt ?? 0, now());
    const wrong = wrongTimes(startsAt, endsAt);
    if (wrong) return wrong;
    if (q.current.all(appId, now()).length >= LIMITS.windows)
      return new MonitorProblem(`An app can have at most ${LIMITS.windows} maintenance windows ahead`, 409);
    const id = shortId();
    db.prepare(
      `INSERT INTO maintenance_windows (id, app_id, service_id, monitor_id, starts_at, ends_at, note, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, appId, serviceId, monitorId, startsAt, endsAt, note, by, now(), now());
    return get(appId, id)!;
  };

  /** What already passed stays as it was: the start of a window that goes on, and a whole one that ended. */
  const change = (appId: string, id: string, input: MaintenanceChange) => {
    const before = get(appId, id);
    if (!before) return new MonitorProblem("not found", 404);
    if (before.state === "ended") return new MonitorProblem("That maintenance already ended", 409);
    if (before.revision !== input.revision) return new MonitorProblem("Someone changed that maintenance meanwhile", 409);
    if (input.startsAt !== before.startsAt && (before.state === "active" || input.startsAt < now() - LATE_MS))
      return new MonitorProblem("Invalid maintenance", 400, "startsAt: what already passed cannot change");
    if (input.endsAt <= now()) return new MonitorProblem("Invalid maintenance", 400, "endsAt: it cannot be in the past");
    const wrong = wrongTimes(input.startsAt, input.endsAt);
    if (wrong) return wrong;
    const saved = db
      .prepare(
        `UPDATE maintenance_windows SET starts_at = ?, ends_at = ?, note = ?, updated_at = ?, revision = revision + 1
         WHERE app_id = ? AND id = ? AND revision = ?`,
      )
      .run(input.startsAt, input.endsAt, input.note, now(), appId, id, input.revision);
    if (Number(saved.changes) === 0) return new MonitorProblem("Someone changed that maintenance meanwhile", 409);
    return get(appId, id)!;
  };

  /** Ends now the window that goes on, and forgets the one that did not begin. */
  const finish = (appId: string, id: string) => {
    const before = get(appId, id);
    if (!before) return new MonitorProblem("not found", 404);
    if (before.state === "ended") return new MonitorProblem("That maintenance already ended", 409);
    if (before.state === "planned") {
      db.prepare("DELETE FROM maintenance_windows WHERE app_id = ? AND id = ?").run(appId, id);
      return { window: before, deleted: true };
    }
    db.prepare(
      "UPDATE maintenance_windows SET ends_at = ?, updated_at = ?, revision = revision + 1 WHERE app_id = ? AND id = ?",
    ).run(now(), now(), appId, id);
    return { window: get(appId, id)!, deleted: false };
  };

  return {
    list: (appId: string) =>
      [...q.current.all(appId, now()), ...q.ended.all(appId, now(), LIMITS.endedWindows)].map((w) => viewOf(w as WindowRow)),
    get,
    create,
    change,
    finish,
    until,
    covers: (monitorId: string, serviceId: string, at: number) => until(monitorId, serviceId, at) !== null,
    /** When the last window of the monitor ended, or null. */
    lastEnd: (monitorId: string, serviceId: string, at: number) =>
      (q.lastEnd.get(monitorId, serviceId, at) as { at: number | null }).at,
    /** The windows that covered some of a period. */
    during: (appId: string, monitorId: string | null, serviceId: string | null, from: number, to: number) =>
      (q.during.all(appId, monitorId, serviceId, to, from) as WindowRow[]).map(viewOf),
    prune: (before: number) =>
      Number(
        db
          .prepare(
            `DELETE FROM maintenance_windows WHERE ends_at < ?1 OR id IN (SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY app_id ORDER BY ends_at DESC) n FROM maintenance_windows
               WHERE ends_at < ?2) WHERE n > ?3)`,
          )
          .run(before, now(), KEPT).changes,
      ),
  };
};
export type Maintenance = ReturnType<typeof createMaintenance>;
