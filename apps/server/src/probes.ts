// External probes: who they are, and what they say about this server from outside. What a probe reports is kept as its own
// evidence. It never changes the history of a monitor (monitor-history.ts) or an incident of a service.
import { type DB, parse, tx } from "./db.ts";
import { PROBE_LIMITS as LIMITS, type ProbeInput, type ProbeReport, type ProbeView } from "./probe-schemas.ts";
import { sha256, shortId, token } from "./util.ts";

export type ProbeRow = {
  id: string;
  name: string;
  token_hash: string;
  prefix: string;
  destinations: string;
  created_by: string | null;
  created_at: number;
  last_report_at: number | null;
  every_ms: number | null;
  stalled: number;
  paused_until: number | null;
  clock_offset_ms: number | null;
};
type OutageRow = {
  id: string;
  kind: "down" | "stalled";
  reason: ProbeView["outages"][number]["reason"];
  started_at: number;
  last_failure_at: number;
  ended_at: number;
  up_ms: number;
  received_at: number;
};

/** A longer pause between two looks at the clock means that this machine slept, or that its clock changed. */
const GAP_MS = 5 * 60_000;

export const createProbes = (db: DB, now: () => number) => {
  const q = {
    all: db.prepare("SELECT * FROM probes ORDER BY created_at, id"),
    one: db.prepare("SELECT * FROM probes WHERE id = ?"),
    byHash: db.prepare("SELECT * FROM probes WHERE token_hash = ?"),
    count: db.prepare("SELECT COUNT(*) n FROM probes"),
    outages: db.prepare("SELECT * FROM probe_outages WHERE probe_id = ? ORDER BY ended_at DESC, id LIMIT ?"),
    // Sent again after an answer that got lost: the first one stays.
    insertOutage: db.prepare(
      `INSERT INTO probe_outages (probe_id, id, kind, reason, started_at, last_failure_at, ended_at, up_ms, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    ),
    trim: db.prepare(
      `DELETE FROM probe_outages WHERE probe_id = ?1 AND id IN (
         SELECT id FROM probe_outages WHERE probe_id = ?1 ORDER BY ended_at DESC, id LIMIT -1 OFFSET ?2)`,
    ),
    seen: db.prepare(
      "UPDATE probes SET last_report_at = ?, every_ms = ?, stalled = ?, paused_until = ?, clock_offset_ms = ? WHERE id = ?",
    ),
  };

  // No probe could report while this server was not running, so its silence counts from here.
  let awakeSince = now();
  let lastLook = awakeSince;
  /** Keeps `awakeSince` right. Whoever tells about silent probes calls it first. */
  const look = () => {
    const at = now();
    if (at < lastLook || at - lastLook > GAP_MS) awakeSince = at;
    lastLook = at;
  };

  const stateOf = (p: ProbeRow): ProbeView["state"] => {
    if (p.last_report_at === null) return "waiting";
    const silence = now() - Math.max(p.last_report_at, awakeSince);
    return silence > Math.max((p.every_ms ?? 0) * LIMITS.missedReports, LIMITS.minSilenceMs) ? "silent" : "reporting";
  };
  const destinationsOf = (p: ProbeRow) => parse<string[]>(p.destinations) ?? [];

  const viewOf = (p: ProbeRow): ProbeView => ({
    id: p.id,
    name: p.name,
    prefix: p.prefix,
    destinations: destinationsOf(p),
    createdAt: p.created_at,
    createdBy: p.created_by,
    state: stateOf(p),
    lastReportAt: p.last_report_at,
    everySeconds: p.every_ms === null ? null : Math.round(p.every_ms / 1000),
    pausedUntil: p.paused_until !== null && p.paused_until > now() ? p.paused_until : null,
    clockOffsetMs: p.clock_offset_ms,
    outages: (q.outages.all(p.id, LIMITS.shownOutages) as OutageRow[]).map((o) => ({
      id: o.id,
      kind: o.kind,
      reason: o.reason,
      startedAt: o.started_at,
      lastFailureAt: o.last_failure_at,
      endedAt: o.ended_at,
      upMs: o.up_ms,
      receivedAt: o.received_at,
    })),
  });
  const get = (id: string) => {
    const row = q.one.get(id) as ProbeRow | undefined;
    return row ? viewOf(row) : null;
  };
  const newSecret = () => {
    const secret = token("prb_", 32);
    return { secret, hash: sha256(secret), prefix: secret.slice(0, 12) };
  };

  /** Null when the server has as many as it takes. */
  const create = (input: ProbeInput, by: string | null) => {
    if ((q.count.get() as { n: number }).n >= LIMITS.probes) return null;
    const { secret, hash, prefix } = newSecret();
    const id = shortId();
    db.prepare(
      "INSERT INTO probes (id, name, token_hash, prefix, destinations, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(id, input.name, hash, prefix, JSON.stringify([...new Set(input.destinations)]), by, now());
    return { probe: get(id)!, secret };
  };

  const update = (id: string, input: ProbeInput) => {
    const destinations = JSON.stringify([...new Set(input.destinations)]);
    db.prepare("UPDATE probes SET name = ?, destinations = ? WHERE id = ?").run(input.name, destinations, id);
    return get(id);
  };

  /** Gives a new credential. The one before stops working, and what the probe reported stays. */
  const rotate = (id: string) => {
    const { secret, hash, prefix } = newSecret();
    db.prepare("UPDATE probes SET token_hash = ?, prefix = ? WHERE id = ?").run(hash, prefix, id);
    const probe = get(id);
    return probe ? { probe, secret } : null;
  };

  const remove = (id: string) => Number(db.prepare("DELETE FROM probes WHERE id = ?").run(id).changes) > 0;

  /** The probe that a credential belongs to, or null. */
  const authenticate = (authorization: string | undefined) => {
    const secret = /^Bearer (prb_[\w-]{20,100})$/.exec(authorization ?? "")?.[1];
    return secret ? ((q.byHash.get(sha256(secret)) as ProbeRow | undefined) ?? null) : null;
  };

  /**
   * Keeps a report. Its times are "so long ago", and count back from the clock of this server: the one of the probe may
   * be wrong. Answers which outages are kept, so that the probe forgets them.
   */
  const report = (probe: ProbeRow, input: ProbeReport) =>
    tx(db, () => {
      const at = now();
      for (const o of input.outages) {
        const startedAt = at - Math.max(o.startedAgoMs, o.lastFailureAgoMs, o.endedAgoMs);
        const endedAt = at - Math.min(o.endedAgoMs, o.lastFailureAgoMs, o.startedAgoMs);
        const failedAt = Math.min(Math.max(at - o.lastFailureAgoMs, startedAt), endedAt);
        const upMs = Math.min(o.upMs, endedAt - startedAt);
        q.insertOutage.run(probe.id, o.id, o.kind, o.reason, startedAt, failedAt, endedAt, upMs, at);
      }
      if (input.outages.length > 0) q.trim.run(probe.id, LIMITS.outages);
      const paused = input.pausedForSeconds === null ? null : at + input.pausedForSeconds * 1000;
      const stalled = input.state === "stalled" ? 1 : 0;
      q.seen.run(at, input.everySeconds * 1000, stalled, paused, input.sentAt - at, probe.id);
      return { accepted: input.outages.map((o) => o.id) };
    });

  return {
    look,
    rows: () => q.all.all() as ProbeRow[],
    list: () => (q.all.all() as ProbeRow[]).map(viewOf),
    get,
    stateOf,
    destinationsOf,
    create,
    update,
    rotate,
    remove,
    authenticate,
    report,
    prune: (before: number) => Number(db.prepare("DELETE FROM probe_outages WHERE ended_at < ?").run(before).changes),
  };
};
export type Probes = ReturnType<typeof createProbes>;
