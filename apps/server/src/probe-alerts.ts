// Tells people when an external probe stops reporting: nobody would notice otherwise that nothing watches this server.
// These messages are about the server and not about an app, so they are not in the deliveries of any app.
import { Effect } from "effect";
import { RETRY_DELAYS_MS } from "./alert-delivery.ts";
import type { Notification } from "./alert-text.ts";
import type { Alerts } from "./alerts.ts";
import type { Audit } from "./audit.ts";
import type { DB } from "./db.ts";
import type { ProbeRow, Probes } from "./probes.ts";

type NoticeRow = {
  probe_id: string;
  destination: string;
  stage: "silent" | "back";
  since: number;
  attempts: number;
  next_attempt_at: number;
  sent_at: number | null;
};

export interface ProbeAlertsOptions {
  probes: Probes;
  alerts: Alerts;
  audit: Audit;
  publicUrl: string;
  now: () => number;
}

export const createProbeAlerts = (db: DB, { probes, alerts, audit, publicUrl, now }: ProbeAlertsOptions) => {
  const url = `${publicUrl.replace(/\/+$/, "")}/#/security/probes`;
  const q = {
    of: db.prepare("SELECT * FROM probe_notices WHERE probe_id = ?"),
    insert: db.prepare(
      "INSERT INTO probe_notices (probe_id, destination, stage, since, next_attempt_at) VALUES (?, ?, 'silent', ?, ?)",
    ),
    back: db.prepare(
      `UPDATE probe_notices SET stage = 'back', attempts = 0, sent_at = NULL, next_attempt_at = ? WHERE probe_id = ? AND destination = ?`,
    ),
    again: db.prepare(
      `UPDATE probe_notices SET stage = 'silent', attempts = 0, sent_at = ?, next_attempt_at = ? WHERE probe_id = ? AND destination = ?`,
    ),
    remove: db.prepare("DELETE FROM probe_notices WHERE probe_id = ? AND destination = ?"),
    due: db.prepare(
      `SELECT n.*, p.name, p.last_report_at FROM probe_notices n JOIN probes p ON p.id = n.probe_id
       WHERE n.sent_at IS NULL AND n.next_attempt_at <= ? ORDER BY n.next_attempt_at LIMIT 10`,
    ),
    sent: db.prepare("UPDATE probe_notices SET sent_at = ? WHERE probe_id = ? AND destination = ?"),
    retry: db.prepare("UPDATE probe_notices SET attempts = ?, next_attempt_at = ? WHERE probe_id = ? AND destination = ?"),
  };

  /** Brings what each destination has to hear up to date with what the probe does now. */
  const settle = (probe: ProbeRow) => {
    const silent = probes.stateOf(probe) === "silent";
    const wanted = probes.destinationsOf(probe);
    const notices = new Map((q.of.all(probe.id) as NoticeRow[]).map((n) => [n.destination, n]));
    for (const [destination, n] of notices) {
      if (!wanted.includes(destination)) q.remove.run(probe.id, destination);
      else if (!silent && n.stage === "silent") {
        // Who did not hear that it was silent does not hear that it is back.
        if (n.sent_at === null) q.remove.run(probe.id, destination);
        else q.back.run(now(), probe.id, destination);
      } else if (silent && n.stage === "back") q.again.run(now(), now(), probe.id, destination);
    }
    if (!silent) return;
    for (const destination of wanted)
      if (!notices.has(destination)) q.insert.run(probe.id, destination, probe.last_report_at ?? now(), now());
  };

  const send = Effect.fn("probes.notice")(function* (n: NoticeRow & { name: string; last_report_at: number | null }) {
    const kind = n.stage === "silent" ? ("probe_silent" as const) : ("probe_silent_recovered" as const);
    const notification: Notification = {
      kind,
      app: { id: "pulso", name: "Pulso" },
      facts: { probeId: n.probe_id, probe: n.name, since: n.since, lastReportAt: n.last_report_at },
      url,
      at: now(),
    };
    const result = yield* alerts.sendOnce(n.destination, notification, `${n.probe_id}-${n.stage}-${n.since}`);
    if (result.ok) {
      if (n.stage === "back") q.remove.run(n.probe_id, n.destination);
      else q.sent.run(now(), n.probe_id, n.destination);
      return;
    }
    const delay = RETRY_DELAYS_MS[n.attempts];
    if (result.retry && delay !== undefined) {
      q.retry.run(n.attempts + 1, now() + Math.max(delay, result.wait), n.probe_id, n.destination);
      return;
    }
    // Not again. The row stays while the probe is silent, or it would be told from the beginning.
    if (n.stage === "back") q.remove.run(n.probe_id, n.destination);
    else q.retry.run(n.attempts + 1, Number.MAX_SAFE_INTEGER, n.probe_id, n.destination);
    audit.record({
      action: "alert.failed",
      actor: null,
      target: n.destination,
      details: { kind, attempts: n.attempts + 1, error: result.error },
    });
  });

  /** Notices the probes that went silent or came back, and sends what is due. */
  const tick = Effect.fn("probes.tick")(function* () {
    probes.look();
    for (const probe of probes.rows()) settle(probe);
    const due = q.due.all(now()) as (NoticeRow & { name: string; last_report_at: number | null })[];
    yield* Effect.forEach(due, send, { discard: true });
  });
  return { tick };
};
