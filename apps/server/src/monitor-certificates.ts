// The last certificate that each monitor saw. Whoever needs to warn before it expires can read `valid_to` here.
import type { DB } from "./db.ts";
import type { CertificateProblem, CertificateView } from "./monitor-history-schemas.ts";
import type { SeenCertificate } from "./monitor-tls.ts";
import { DAY } from "./util.ts";

/** A certificate of a check: how many redirects led to it, and whether reading it took one more handshake. */
export interface CheckedCertificate extends SeenCertificate {
  readonly redirects: number;
  readonly inspected: boolean;
}
type CertificateRow = {
  checked_at: number;
  problem: CertificateProblem | null;
  valid_from: number | null;
  valid_to: number | null;
  redirects: number;
  fingerprint: string | null;
  since: number;
  inspected_at: number | null;
};

/** One extra handshake per hour is enough for a certificate that stays wrong. */
const INSPECT_EVERY_MS = 3_600_000;

export const createMonitorCertificates = (db: DB) => {
  const select = db.prepare("SELECT * FROM monitor_certificates WHERE monitor_id = ?");
  const rowOf = (id: string) => select.get(id) as CertificateRow | undefined;

  /** Whether to make the extra handshake that reads a refused certificate. */
  const mayInspect = (id: string, problem: CertificateProblem, at: number) => {
    const row = rowOf(id);
    return row?.problem !== problem || row.inspected_at === null || Math.abs(at - row.inspected_at) >= INSPECT_EVERY_MS;
  };

  const record = (id: string, seen: CheckedCertificate, at: number) => {
    const before = rowOf(id);
    // The same problem as before, and nobody read the certificate this time.
    const known = seen.fingerprint === null && !seen.inspected && before?.problem === seen.problem ? before : undefined;
    const fingerprint = known ? known.fingerprint : seen.fingerprint;
    const same = before !== undefined && before.fingerprint === fingerprint && (fingerprint !== null || known !== undefined);
    db.prepare(
      `INSERT OR REPLACE INTO monitor_certificates
         (monitor_id, checked_at, problem, valid_from, valid_to, redirects, fingerprint, since, inspected_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      at,
      seen.problem,
      known ? known.valid_from : seen.validFrom,
      known ? known.valid_to : seen.validTo,
      seen.redirects,
      fingerprint,
      same ? before.since : at,
      seen.inspected ? at : (before?.inspected_at ?? null),
    );
  };

  const forget = (id: string) => db.prepare("DELETE FROM monitor_certificates WHERE monitor_id = ?").run(id);

  const view = (id: string, now: number): CertificateView | null => {
    const row = rowOf(id);
    if (!row) return null;
    // It may have expired since the last check, as while the monitor is paused.
    const problem = row.problem ?? (row.valid_to !== null && row.valid_to <= now ? "expired" : null);
    return {
      valid: problem === null,
      problem,
      validFrom: row.valid_from,
      validTo: row.valid_to,
      daysLeft: row.valid_to === null ? null : Math.floor((row.valid_to - now) / DAY),
      redirects: row.redirects,
      checkedAt: row.checked_at,
      since: row.since,
    };
  };

  return { mayInspect, record, forget, view };
};
