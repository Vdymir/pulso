// What came with each credential, by day of UTC: a table of counts for each signal, and the same rules for all. It also has
// the other two questions that every signal asks: which service a resource belongs to, and how much space is left.
import type { BackendCredentials, CredentialRow, Sender } from "./backend-credentials.ts";
import { readResource } from "./backend-span-fields.ts";
import type { Refusal, Signal } from "./backend-signals.ts";
import { type DB, parse, tx } from "./db.ts";
import { IDENTIFIER } from "./execution-context.ts";
import type { Attributes } from "./otlp-common.ts";
import { DAY } from "./util.ts";

/** Refused requests are written down this often, so that a flood of them does not write each time. */
const FLUSH_MS = 10_000;
const KEPT_DAYS = 30;

export type Counts<K extends string> = Partial<Record<K, number>>;
export const add = <K extends string>(into: Counts<K>, key: K, n = 1) => {
  if (n > 0) into[key] = (into[key] ?? 0) + n;
};
export const merge = <K extends string>(into: Counts<K>, from: Counts<K>) => {
  for (const [key, n] of Object.entries(from) as [K, number][]) add(into, key, n);
  return into;
};

/** What a request left. */
export interface Came<Rejection extends string> {
  /** Now in the database, whether they came now or before. */
  readonly accepted: number;
  readonly repeated: number;
  readonly rejected: Counts<Rejection>;
  /** Left out because somebody chose so, which is no problem. Only in the tables that have it. */
  readonly filtered?: Counts<string>;
}

type Row = {
  day: number;
  requests: number;
  accepted: number;
  repeated: number;
  rejected: string;
  refused: string;
  filtered?: string;
  accepted_at: number | null;
  problem_at: number | null;
};

export const createIntake = <Rejection extends string>(
  db: DB,
  { table, filters = false, now }: { table: "backend_intake" | "backend_log_intake"; filters?: boolean; now: () => number },
) => {
  const columns = [
    "requests",
    "accepted",
    "repeated",
    "rejected",
    "refused",
    "accepted_at",
    "problem_at",
    ...(filters ? ["filtered"] : []),
  ];
  const q = {
    one: db.prepare(`SELECT * FROM ${table} WHERE credential_id = ? AND day = ?`),
    days: db.prepare(`SELECT * FROM ${table} WHERE app_id = ? AND day > ?`),
    save: db.prepare(
      `INSERT INTO ${table} (credential_id, app_id, day, ${columns.join(", ")}) VALUES (?, ?, ?, ${columns.map(() => "?").join(", ")})
       ON CONFLICT (credential_id, day) DO UPDATE SET ${columns.map((c) => `${c} = excluded.${c}`).join(", ")}`,
    ),
    prune: db.prepare(`DELETE FROM ${table} WHERE day < ?`),
    credential: db.prepare("SELECT 1 FROM backend_credentials WHERE id = ?"),
  };
  type Pending = { appId: string; refused: Counts<Refusal>; at: number; savedAt: number };
  const pending = new Map<string, Pending>();

  /** Adds to the counts of today, with what was refused since the last time. */
  const note = (credentialId: string, appId: string, came: Came<Rejection> | null) =>
    tx(db, () => {
      const waiting = pending.get(credentialId);
      if (waiting) pending.set(credentialId, { ...waiting, refused: {}, savedAt: now() });
      // Revoked meanwhile: its counts went with it.
      if (!q.credential.get(credentialId)) return void pending.delete(credentialId);
      const day = Math.floor(now() / DAY);
      const row = q.one.get(credentialId, day) as Row | undefined;
      const rejected = merge(parse<Counts<Rejection>>(row?.rejected) ?? {}, came?.rejected ?? {});
      const refused = merge(parse<Counts<Refusal>>(row?.refused) ?? {}, waiting?.refused ?? {});
      const refusedAt = Object.keys(waiting?.refused ?? {}).length > 0 ? waiting!.at : null;
      const problemAt = Object.keys(came?.rejected ?? {}).length > 0 ? now() : refusedAt;
      q.save.run(
        credentialId,
        appId,
        day,
        (row?.requests ?? 0) + (came ? 1 : 0),
        (row?.accepted ?? 0) + (came?.accepted ?? 0),
        (row?.repeated ?? 0) + (came?.repeated ?? 0),
        JSON.stringify(rejected),
        JSON.stringify(refused),
        came && came.accepted > 0 ? now() : (row?.accepted_at ?? null),
        problemAt ?? row?.problem_at ?? null,
        ...(filters ? [JSON.stringify(merge(parse<Counts<string>>(row?.filtered) ?? {}, came?.filtered ?? {}))] : []),
      );
    });

  const refuse = (sender: CredentialRow, reason: Refusal) => {
    const p = pending.get(sender.id) ?? { appId: sender.app_id, refused: {}, at: 0, savedAt: Number.NEGATIVE_INFINITY };
    add(p.refused, reason);
    p.at = now();
    pending.set(sender.id, p);
    if (Math.abs(p.at - p.savedAt) >= FLUSH_MS) note(sender.id, sender.app_id, null);
  };

  /** The last 7 days of UTC, today included, and when something last came or failed. */
  const read = (appId: string) => {
    for (const [id, p] of pending) if (p.appId === appId && Object.keys(p.refused).length > 0) note(id, appId, null);
    const today = Math.floor(now() / DAY);
    const days = q.days.all(appId, today - KEPT_DAYS) as Row[];
    const week = {
      requests: 0,
      accepted: 0,
      repeated: 0,
      rejected: {} as Counts<Rejection>,
      refused: {} as Counts<Refusal>,
      filtered: {} as Counts<string>,
    };
    for (const row of days.filter((d) => d.day > today - 7)) {
      week.requests += row.requests;
      week.accepted += row.accepted;
      week.repeated += row.repeated;
      merge(week.rejected, parse<Counts<Rejection>>(row.rejected) ?? {});
      merge(week.refused, parse<Counts<Refusal>>(row.refused) ?? {});
      merge(week.filtered, parse<Counts<string>>(row.filtered) ?? {});
    }
    const latest = (key: "accepted_at" | "problem_at") => Math.max(0, ...days.map((d) => d[key] ?? 0)) || null;
    return { week, lastAcceptedAt: latest("accepted_at"), lastProblemAt: latest("problem_at") };
  };

  return { note, refuse, read, prune: () => void q.prune.run(Math.floor(now() / DAY) - KEPT_DAYS) };
};

/** Where what a resource sends goes, or why it does not go anywhere. */
export const sourceOf = (sender: Sender, resource: Attributes) => {
  const said = readResource(resource);
  if (said.environment !== null && said.environment !== sender.environment) return "other_environment";
  // What an SDK says when nobody gave it a name.
  const unnamed = said.service === null || /^unknown_service(?::|$)/.test(said.service);
  if (sender.service !== null && !unnamed && said.service !== sender.service) return "other_service";
  const service = sender.service ?? said.service;
  if (service === null) return "no_service";
  if (!IDENTIFIER.test(service)) return "invalid_service";
  return { service, version: said.version };
};

/** An app may take all the space of a signal, or half when another one also has a credential for it. */
export const createStorage = (
  db: DB,
  {
    table,
    credentials,
    signal,
    maxBytes,
  }: { table: "backend_sources" | "backend_log_sources"; credentials: BackendCredentials; signal: Signal; maxBytes: number },
) => {
  const used = db.prepare(
    `SELECT COALESCE(SUM(bytes), 0) server, COALESCE(SUM(CASE WHEN app_id = ? THEN bytes END), 0) app FROM ${table}`,
  );
  return (appId: string) => {
    const { server, app } = used.get(appId) as { server: number; app: number };
    const allowed = credentials.others(appId, signal) ? maxBytes / 2 : maxBytes;
    const share = Math.max(server / maxBytes, app / allowed);
    const state = share >= 1 ? ("full" as const) : share >= 0.8 ? ("nearly_full" as const) : ("ok" as const);
    return { state, share, bytes: app, serverBytes: server, maxBytes: allowed };
  };
};
