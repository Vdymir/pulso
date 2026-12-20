// Audit log: who changed what in Pulso, when and from where.
//
// Entries never hold secrets (passwords, tokens, invites, webhook secrets). End-user IDs are stored as a
// short hash, so the log can prove an erasure or export happened without keeping the person's ID.
import type { Principal } from "./access.ts";
import { type DB, parse } from "./db.ts";
import { nowMillis, DAY, sha256, shortId } from "./util.ts";

/** Entries older than this are deleted by the hourly sweep. */
export const AUDIT_RETENTION_MS = 365 * DAY;

export type AuditActor = Pick<Principal, "kind" | "id" | "name" | "email" | "sessionHash"> | null;

export interface AuditInput {
  action: string;
  actor: AuditActor;
  appId?: string | null;
  /** What the action touched: a member, token, flag key, issue… Never a secret. */
  target?: string | null;
  details?: Record<string, unknown>;
  client?: string | undefined;
}

type AuditRow = {
  seq: number;
  id: string;
  at: number;
  app_id: string | null;
  actor_kind: string | null;
  actor_id: string | null;
  actor_name: string | null;
  via: string | null;
  action: string;
  target: string | null;
  details: string | null;
  client: string | null;
};

/** Short, stable pseudonym for an end-user ID. */
export const pseudonym = (value: string) => `sha256:${sha256(value).slice(0, 16)}`;

export const createAudit = (db: DB, now: () => number = nowMillis) => {
  const insert = db.prepare(
    `INSERT INTO audit_log (id, at, app_id, actor_kind, actor_id, actor_name, via, action, target, details, client)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const record = ({ action, actor, appId, target, details, client }: AuditInput) => {
    insert.run(
      shortId(),
      now(),
      appId ?? null,
      actor?.kind ?? null,
      actor?.id ?? null,
      actor ? (actor.email ?? actor.name) : null,
      actor ? (actor.sessionHash ? "session" : "bearer") : null,
      action,
      target ?? null,
      details && Object.keys(details).length ? JSON.stringify(details) : null,
      client ?? null,
    );
  };

  /** Newest first. `before` is the `next` cursor of the previous page. */
  const list = (filter: {
    limit: number;
    before?: number;
    action?: string | undefined;
    appId?: string | undefined;
    actorId?: string | undefined;
  }) => {
    const where: string[] = [];
    const args: (string | number)[] = [];
    const when = (clause: string, ...values: (string | number)[]) => {
      where.push(clause);
      args.push(...values);
    };
    if (filter.before !== undefined) when("seq < ?", filter.before);
    if (filter.action) when("(action = ? OR action LIKE ?)", filter.action, `${filter.action}.%`);
    if (filter.appId) when("app_id = ?", filter.appId);
    if (filter.actorId) when("actor_id = ?", filter.actorId);
    const rows = db
      .prepare(`SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`)
      .all(...args, filter.limit + 1) as AuditRow[];
    const page = rows.slice(0, filter.limit);
    return {
      entries: page.map((r) => ({
        id: r.id,
        at: r.at,
        appId: r.app_id,
        actor: r.actor_kind ? { kind: r.actor_kind, id: r.actor_id, name: r.actor_name, via: r.via } : null,
        action: r.action,
        target: r.target,
        details: parse<Record<string, unknown>>(r.details),
        client: r.client,
      })),
      next: rows.length > filter.limit ? (page.at(-1)?.seq ?? null) : null,
    };
  };

  const count = (action: string, since: number, extra = "") =>
    Number(
      (
        db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action = ? AND at >= ? ${extra}`).get(action, since) as {
          n: number;
        }
      ).n,
    );

  const prune = () => Number(db.prepare("DELETE FROM audit_log WHERE at < ?").run(now() - AUDIT_RETENTION_MS).changes);

  return { record, list, count, prune };
};

export type Audit = ReturnType<typeof createAudit>;
