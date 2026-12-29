// Tells people about the incidents and certificates of monitored services, through the alert rules of kind `service` and
// the same destinations, outbox and retries as every other alert (alerts.ts).
//
// It runs apart from the checks, every 30 seconds, and compares what is true now with what each destination was told. So
// a restart at any point repeats nothing and forgets nothing, and what falls together is told together. What it decides
// and what it queues are saved in one transaction.
import type { Alerts } from "./alerts.ts";
import { type RuleRow, serviceSettings } from "./alert-rules.ts";
import type { Notification } from "./alert-text.ts";
import { type DB, parse, tx } from "./db.ts";
import type { Maintenance } from "./maintenance.ts";
import { createCertificateAlerts } from "./service-alert-certificates.ts";
import type { ServiceFacts, ServiceKind } from "./service-alert-text.ts";
import { INCIDENT_LIMITS } from "./service-incident-schemas.ts";
import { downMsOf, isSeenDown, WATCHED, type WatchedIncident } from "./service-incident-report.ts";
import type { ServiceIncidents } from "./service-incidents.ts";
import { DAY, shortId } from "./util.ts";

/** Each destination of a rule gets one message of each kind in this time, with everything that happened meanwhile. */
export const PACE_MS = 3 * 60_000;
/** While nobody acknowledges an incident, from when it was told. These three and no more. */
export const REMINDERS_MS = [1, 6, 24].map((hours) => hours * 3_600_000);
/** An end that could not be told for this long, as with the rule paused, is no news any more. */
const OLD_NEWS_MS = DAY;
/** Incidents or certificates that one message lists. It always says how many there are. */
const LISTED = 5;

type NoticeRow = {
  stage: "down" | "recovered" | "ended";
  key: string | null;
  heard: number;
  done: number;
  downs: number;
  reminders: number;
  down_at: number;
};
/** `closed_at` is when Pulso knew that it had ended, which without a recovery is later than `ended_at`. */
type Row = WatchedIncident & Partial<NoticeRow> & { closed_at?: number | null };
type Told = { row: Row; kind: ServiceKind; next: Partial<NoticeRow> };

export const createServiceAlerts = (
  db: DB,
  deps: {
    alerts: Alerts;
    incidents: ServiceIncidents;
    maintenance: Maintenance;
    /** False when monitoring is off: nobody knows anything new, so nothing is said. */
    enabled: boolean;
    publicUrl: string;
    now: () => number;
  },
) => {
  const { alerts, incidents, maintenance, enabled, now } = deps;
  const base = deps.publicUrl.replace(/\/+$/, "");
  const NOTICE = "n.stage, n.key, n.heard, n.done, n.downs, n.reminders, n.down_at";
  const q = {
    rules: db.prepare("SELECT * FROM alert_rules WHERE kind = 'service' AND enabled = 1 ORDER BY app_id, created_at"),
    open: db.prepare(
      `SELECT ${WATCHED}, ${NOTICE} FROM service_incidents i JOIN monitors m ON m.id = i.monitor_id
       LEFT JOIN service_incident_notices n ON n.incident_id = i.id AND n.rule_id = ?2 AND n.destination = ?3
       WHERE i.app_id = ?1 AND i.ended_at IS NULL ORDER BY i.started_at, i.id`,
    ),
    ended: db.prepare(
      `SELECT ${WATCHED}, ${NOTICE},
         (SELECT MAX(at) FROM service_incident_events e WHERE e.incident_id = i.id AND e.kind = 'ended') closed_at
       FROM service_incident_notices n JOIN service_incidents i ON i.id = n.incident_id
       LEFT JOIN monitors m ON m.id = i.monitor_id
       WHERE n.rule_id = ? AND n.destination = ? AND n.done = 0 AND i.ended_at IS NOT NULL ORDER BY i.ended_at, i.id`,
    ),
    delivery: db.prepare("SELECT status FROM alert_deliveries WHERE destination = ? AND dedup_key = ?"),
    // The dispatcher may be sending it at this moment. Then it arrives, and what follows it too.
    replace: db.prepare(
      `UPDATE alert_deliveries SET status = 'suppressed', next_attempt_at = NULL, last_error = 'no longer true'
       WHERE destination = ? AND dedup_key = ? AND status = 'pending'`,
    ),
    /** Incidents of one message that are still as it says. */
    stillOpen: db.prepare(
      `SELECT COUNT(*) n FROM service_incident_notices n JOIN service_incidents i ON i.id = n.incident_id
       WHERE n.rule_id = ? AND n.destination = ? AND n.key = ? AND (i.ended_at IS NULL) = ?`,
    ),
    save: db.prepare(
      `INSERT INTO service_incident_notices (incident_id, rule_id, destination, stage, key, heard, done, downs, reminders, down_at, told_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (incident_id, rule_id, destination) DO UPDATE SET stage = excluded.stage, key = excluded.key,
         heard = excluded.heard, done = excluded.done, downs = excluded.downs, reminders = excluded.reminders,
         down_at = excluded.down_at, told_at = excluded.told_at`,
    ),
    settle: db.prepare(
      `UPDATE service_incident_notices SET stage = ?, key = ?, heard = ?, done = ?
       WHERE incident_id = ? AND rule_id = ? AND destination = ?`,
    ),
    recent: db.prepare(
      `SELECT 1 FROM alert_deliveries WHERE rule_id = ? AND destination = ? AND kind = ? AND created_at > ? AND created_at <= ? LIMIT 1`,
    ),
    evaluated: db.prepare(
      "UPDATE alert_rules SET last_evaluated_at = ?, state = ?, last_fired_at = COALESCE(?, last_fired_at) WHERE id = ?",
    ),
  };

  /**
   * Whether the fall can be told: checks see it now, and nobody is working on the service. After a maintenance it takes
   * a failure from after its end, because the last one may be from before the work was done.
   */
  const isNews = (i: WatchedIncident, at: number) => {
    if (!isSeenDown(i, at) || !i.m_failures || i.monitor_id === null || i.service_id === null) return false;
    if (maintenance.covers(i.monitor_id, i.service_id, at)) return false;
    const end = maintenance.lastEnd(i.monitor_id, i.service_id, at);
    return end === null || end < i.started_at || i.last_failure_at >= end;
  };

  /** What this destination should hear now about one incident, if anything. It also writes down what became of the last. */
  const decide = (row: Row, ruleId: string, destination: string, environment: string | null, at: number): Told | null => {
    const isOpen = row.ended_at === null;
    if (row.stage === undefined || row.stage === null)
      return isOpen && (environment === null || row.environment === environment) && isNews(row, at)
        ? { row, kind: "service_down", next: { stage: "down", downs: 1, down_at: at } }
        : null;
    let { stage, key = null, heard = 0 } = row;
    const { downs = 1, reminders = 0, down_at: downAt = at } = row;
    const settle = (done = 0) => q.settle.run(stage, key, heard, done, row.id, ruleId, destination);
    if (key !== null) {
      const dedup = `${ruleId}:${key}`;
      let status = (q.delivery.get(destination, dedup) as { status: string } | undefined)?.status ?? "failed";
      const isFalse = isOpen !== (stage === "down");
      if (status === "pending") {
        // It waits for a retry. If it is no longer true for any of its incidents, what happened next replaces it.
        const same = Number((q.stillOpen.get(ruleId, destination, key, Number(!isOpen)) as { n: number }).n);
        if (!isFalse || same > 0) return null;
        q.replace.run(destination, dedup);
        status = "suppressed";
      }
      if (stage === "down" && status !== "failed") heard = 1;
      // They never heard that it recovered, so there is nothing to correct.
      if (stage === "recovered" && isOpen && status === "suppressed") stage = "down";
      key = null;
      settle(stage !== "down" && !isOpen ? 1 : 0);
    }
    if (isOpen) {
      if (!isNews(row, at)) return null;
      if (stage !== "down") return { row, kind: "service_down", next: { stage: "down", downs: downs + 1, down_at: at, heard } };
      const passed = REMINDERS_MS.filter((ms) => at - downAt >= ms).length;
      return passed > reminders && row.acknowledged_at === null
        ? { row, kind: "service_reminder", next: { stage: "down", reminders: passed, heard } }
        : null;
    }
    if (stage !== "down") return null;
    // Nobody heard that it was down, or it was too long ago.
    if (heard === 0 || at - (row.closed_at ?? row.ended_at!) > OLD_NEWS_MS) {
      settle(1);
      return null;
    }
    if (row.end_reason !== "recovered") return { row, kind: "service_ended", next: { stage: "ended", heard } };
    // It already fell again once after saying that it had recovered. This time it has to last.
    if (downs > 1 && at - row.ended_at! < INCIDENT_LIMITS.reopenMs) return null;
    if (downs > 1 && row.m_state === "up" && (row.m_failures ?? 0) > 0) return null;
    return { row, kind: "service_recovered", next: { stage: "recovered", heard } };
  };

  const itemOf = (i: Row, at: number, again: boolean): ServiceFacts["items"][number] => ({
    incidentId: i.id,
    service: i.service,
    environment: i.environment,
    monitor: i.monitor,
    startedAt: i.started_at,
    startedExact: i.started_exact === 1,
    endedAt: i.ended_at,
    endReason: i.end_reason,
    downMs: downMsOf(i, at),
    unobservedMs: i.unobserved_ms,
    reason: i.last_reason,
    status: i.last_status,
    again,
  });

  const notificationOf = (appId: string, kind: ServiceKind, facts: ServiceFacts, incidentId?: string): Notification => ({
    kind,
    app: alerts.appOf(appId),
    facts,
    url: `${base}/#/apps/${encodeURIComponent(appId)}/services${incidentId ? `/incidents/${encodeURIComponent(incidentId)}` : ""}`,
    at: now(),
  });
  const isPaced = (ruleId: string, destination: string, kind: ServiceKind, at: number) =>
    q.recent.get(ruleId, destination, kind, at - PACE_MS, at) === undefined;

  const certificates = createCertificateAlerts(db, maintenance);

  /** Everything that one destination of a rule should hear now, in as few messages as there are kinds. */
  const tell = (rule: RuleRow, destination: string, at: number) => {
    const settings = serviceSettings(rule);
    const send = (kind: ServiceKind, facts: ServiceFacts, incidentId?: string) => {
      const key = `${kind}:${shortId()}`;
      const n = notificationOf(rule.app_id, kind, facts, incidentId);
      alerts.enqueue(rule.app_id, rule.id, [destination], key, n);
      return key;
    };
    const rows = [...(q.open.all(rule.app_id, rule.id, destination) as Row[]), ...(q.ended.all(rule.id, destination) as Row[])];
    const told = rows.flatMap((row) => decide(row, rule.id, destination, settings.environment, at) ?? []);
    let sent = false;
    for (const kind of ["service_down", "service_reminder", "service_recovered", "service_ended"] as const) {
      const group = told.filter((x) => x.kind === kind && (kind !== "service_reminder" || settings.reminders));
      const [first] = group;
      if (!first || !isPaced(rule.id, destination, kind, at)) continue;
      const items = group.slice(0, LISTED).map(({ row, next }) => itemOf(row, at, (next.downs ?? row.downs ?? 1) > 1));
      const key = send(kind, { total: group.length, items }, group.length === 1 ? first.row.id : undefined);
      for (const { row, next } of group) {
        const { stage = "down", heard = 0 } = next;
        const downs = next.downs ?? row.downs ?? 1;
        const reminders = next.reminders ?? row.reminders ?? 0;
        const downAt = next.down_at ?? row.down_at ?? at;
        q.save.run(row.id, rule.id, destination, stage, key, heard, 0, downs, reminders, downAt, at);
      }
      sent = true;
    }
    if (settings.certificates && isPaced(rule.id, destination, "certificate", at)) {
      const due = certificates.due(rule, destination, settings.environment, at);
      if (due.length > 0) {
        send("certificate", { total: due.length, items: [], certificates: due.slice(0, LISTED).map((x) => x.item) });
        for (const x of due) certificates.told(x, rule.id, destination, at);
        sent = true;
      }
    }
    return { sent, firing: rows.some((row) => row.ended_at === null && isSeenDown(row, at)) };
  };

  const tick = () => {
    if (!enabled) return;
    tx(db, () => incidents.giveUpLost(now()));
    for (const { id } of q.rules.all() as RuleRow[])
      // One transaction for each rule, so that a check waits for one of them at most.
      tx(db, () => {
        const rule = db.prepare("SELECT * FROM alert_rules WHERE id = ? AND kind = 'service' AND enabled = 1").get(id) as
          RuleRow | undefined;
        if (!rule) return;
        const at = now();
        const answers = (parse<string[]>(rule.destinations) ?? []).map((destination) => tell(rule, destination, at));
        const sent = answers.some((x) => x.sent);
        q.evaluated.run(at, answers.some((x) => x.firing) ? "firing" : "ok", sent ? at : null, id);
      });
  };

  return { tick };
};
export type ServiceAlerts = ReturnType<typeof createServiceAlerts>;
