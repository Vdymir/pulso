// Which certificates are worth a warning: the ones that expire soon, at a few fixed moments, and the ones with a problem.
import type { RuleRow } from "./alert-rules.ts";
import type { DB } from "./db.ts";
import type { Maintenance } from "./maintenance.ts";
import type { CertificateProblem } from "./monitor-history-schemas.ts";
import { isStale } from "./monitor-state.ts";
import type { ServiceFacts } from "./service-alert-text.ts";
import { DAY } from "./util.ts";

/** Days before the end. Each is told once for each certificate. */
export const CERTIFICATE_DAYS = [1, 3, 7, 14] as const;
/** The same warning about the same monitor waits this long, whatever certificate it is: two servers may alternate theirs. */
const REPEAT_MS = DAY;

type Row = {
  id: string;
  name: string;
  service_id: string;
  interval_seconds: number;
  service: string;
  environment: string;
  checked_at: number;
  problem: CertificateProblem | null;
  valid_from: number | null;
  valid_to: number | null;
  fingerprint: string | null;
};
export type DueCertificate = {
  item: NonNullable<ServiceFacts["certificates"]>[number];
  monitorId: string;
  certificate: string;
  mark: string;
};

/**
 * What to warn about: a problem, or the closest moment that already passed. One that is made to last little, such as the
 * ones of a week, is renewed later, so only the moments in the last third of its life count.
 */
export const markOf = (c: Pick<Row, "problem" | "valid_from" | "valid_to">, at: number) => {
  if (c.problem !== null) return c.problem;
  if (c.valid_to === null) return null;
  if (c.valid_to <= at) return "expired";
  const third = c.valid_from === null ? Number.POSITIVE_INFINITY : (c.valid_to - c.valid_from) / 3;
  const days = CERTIFICATE_DAYS.find((n) => c.valid_to! - at <= n * DAY && n * DAY <= third);
  return days === undefined ? null : String(days);
};

export const createCertificateAlerts = (db: DB, maintenance: Maintenance) => {
  const q = {
    watched: db.prepare(
      `SELECT m.id, m.name, m.service_id, m.interval_seconds, s.name service, s.environment, c.checked_at, c.problem,
         c.valid_from, c.valid_to, c.fingerprint
       FROM monitor_certificates c JOIN monitors m ON m.id = c.monitor_id JOIN services s ON s.id = m.service_id
       WHERE m.app_id = ? AND m.paused = 0 AND (c.problem IS NOT NULL OR c.valid_to < ?) ORDER BY c.valid_to, m.id`,
    ),
    told: db.prepare(
      "SELECT certificate, mark, told_at FROM certificate_notices WHERE monitor_id = ? AND rule_id = ? AND destination = ?",
    ),
    save: db.prepare(
      `INSERT OR REPLACE INTO certificate_notices (monitor_id, rule_id, destination, certificate, mark, told_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ),
    // A problem without a certificate to tell it from the next one ends when the monitor sees a good one.
    forget: db.prepare(
      `DELETE FROM certificate_notices WHERE rule_id = ? AND destination = ? AND certificate = '' AND told_at < ?
         AND monitor_id IN (SELECT monitor_id FROM monitor_certificates WHERE problem IS NULL)`,
    ),
  };

  const due = (rule: RuleRow, destination: string, environment: string | null, at: number): DueCertificate[] => {
    q.forget.run(rule.id, destination, at - REPEAT_MS);
    const rows = q.watched.all(rule.app_id, at + Math.max(...CERTIFICATE_DAYS) * DAY + 1) as Row[];
    return rows.flatMap((row) => {
      if (environment !== null && row.environment !== environment) return [];
      // What nobody checked lately may have been renewed since.
      if (isStale({ conclusiveAt: row.checked_at }, row.interval_seconds, at)) return [];
      const mark = markOf(row, at);
      if (mark === null || maintenance.covers(row.id, row.service_id, at)) return [];
      const certificate = row.fingerprint ?? (row.valid_to === null ? "" : String(row.valid_to));
      const told = q.told.all(row.id, rule.id, destination) as { certificate: string; mark: string; told_at: number }[];
      const isSame = (other: string) => other === mark || (Number(other) > 0 && Number(other) <= Number(mark));
      if (told.some((x) => isSame(x.mark) && (x.certificate === certificate || Math.abs(at - x.told_at) < REPEAT_MS))) return [];
      const { name: monitor, service, valid_to: validTo, problem } = row;
      const item = {
        service,
        environment: row.environment,
        monitor,
        problem: problem ?? (mark === "expired" ? ("expired" as const) : null),
        validTo,
        daysLeft: validTo === null ? null : Math.floor((validTo - at) / DAY),
      };
      return [{ item, monitorId: row.id, certificate, mark }];
    });
  };
  const told = (x: DueCertificate, ruleId: string, destination: string, at: number) =>
    q.save.run(x.monitorId, ruleId, destination, x.certificate, x.mark, at);

  return { due, told };
};
