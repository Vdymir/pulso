// What backends send their telemetry with. It only writes, for one app and one environment, and opens no route of the API. The
// public keys of the apps, the tokens of the API and the credentials of the probes do not work here.
import type { Level, LogText } from "./backend-log-levels.ts";
import {
  BACKEND_LIMITS as LIMITS,
  type BackendCredential,
  type BackendCredentialChange,
  type BackendCredentialInput,
} from "./backend-trace-schemas.ts";
import type { Signal } from "./backend-signals.ts";
import { type DB, parse, tx } from "./db.ts";
import { sha256, shortId, token } from "./util.ts";

const HOUR = 3_600_000;
export type CredentialRow = {
  id: string;
  app_id: string;
  name: string;
  environment: string;
  service: string | null;
  signals: string;
  log_level: Level;
  log_text: LogText;
  token_hash: string;
  prefix: string;
  old_hash: string | null;
  old_until: number | null;
  old_used_at: number | null;
  created_by: string | null;
  created_at: number;
  rotated_at: number | null;
  last_used_at: number | null;
};
/** Who sends a request. `old` when it came with the secret before the last replacement. */
export type Sender = CredentialRow & { readonly old: boolean };

const writes = (signal: string) => `EXISTS (SELECT 1 FROM json_each(signals) WHERE value = ${signal})`;

export const createBackendCredentials = (db: DB, now: () => number) => {
  const q = {
    all: db.prepare("SELECT * FROM backend_credentials WHERE app_id = ? ORDER BY created_at, id"),
    one: db.prepare("SELECT * FROM backend_credentials WHERE app_id = ? AND id = ?"),
    byHash: db.prepare("SELECT * FROM backend_credentials WHERE token_hash = ?"),
    byOldHash: db.prepare("SELECT * FROM backend_credentials WHERE old_hash = ? AND old_until > ?"),
    used: db.prepare(`UPDATE backend_credentials SET last_used_at = ?1 WHERE id = ?2 AND ${writes("?3")}`),
    oldUsed: db.prepare(`UPDATE backend_credentials SET old_used_at = ?1, last_used_at = ?1 WHERE id = ?2 AND ${writes("?3")}`),
    exists: db.prepare("SELECT 1 FROM backend_credentials WHERE id = ?"),
    allows: db.prepare(`SELECT 1 FROM backend_credentials WHERE id = ? AND ${writes("?")}`),
    others: db.prepare(`SELECT 1 FROM backend_credentials WHERE app_id <> ? AND ${writes("?")} LIMIT 1`),
  };
  const viewOf = (c: CredentialRow): BackendCredential => ({
    id: c.id,
    name: c.name,
    environment: c.environment,
    service: c.service,
    signals: parse<Signal[]>(c.signals) ?? [],
    logs: { minLevel: c.log_level, text: c.log_text },
    prefix: c.prefix,
    createdAt: c.created_at,
    createdBy: c.created_by,
    rotatedAt: c.rotated_at,
    lastUsedAt: c.last_used_at,
    previous: c.old_until !== null && c.old_until > now() ? { until: c.old_until, lastUsedAt: c.old_used_at } : null,
  });
  const get = (appId: string, id: string) => {
    const row = q.one.get(appId, id) as CredentialRow | undefined;
    return row ? viewOf(row) : null;
  };
  const newSecret = () => {
    const secret = token("otlp_", 32);
    return { secret, hash: sha256(secret), prefix: secret.slice(0, 13) };
  };

  /** Null when the app has as many as it may. */
  const create = (appId: string, input: BackendCredentialInput, by: string | null) =>
    tx(db, () => {
      if (q.all.all(appId).length >= LIMITS.credentialsPerApp) return null;
      const { secret, hash, prefix } = newSecret();
      const id = shortId();
      db.prepare(
        `INSERT INTO backend_credentials (id, app_id, name, environment, service, signals, log_level, log_text, token_hash, prefix,
           created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        appId,
        input.name,
        input.environment,
        input.service,
        JSON.stringify(input.signals),
        input.logs.minLevel,
        input.logs.text,
        hash,
        prefix,
        by,
        now(),
      );
      return { credential: get(appId, id)!, secret };
    });

  /** Changes what it may write, from its next request on and in the middle of the one that is being stored. */
  const change = (appId: string, id: string, { signals, logs }: BackendCredentialChange) => {
    const { changes } = db
      .prepare(
        `UPDATE backend_credentials SET signals = COALESCE(?, signals), log_level = COALESCE(?, log_level),
           log_text = COALESCE(?, log_text) WHERE app_id = ? AND id = ?`,
      )
      .run(signals ? JSON.stringify(signals) : null, logs?.minLevel ?? null, logs?.text ?? null, appId, id);
    return Number(changes) > 0 ? get(appId, id) : null;
  };

  /** Gives a new secret. The current one works for some hours more, and the one before it no longer does. */
  const rotate = (appId: string, id: string, overlapHours: number) =>
    tx(db, () => {
      const { secret, hash, prefix } = newSecret();
      const at = now();
      const overlap = overlapHours > 0 ? 1 : 0;
      const { changes } = db
        .prepare(
          `UPDATE backend_credentials SET old_hash = CASE ?1 WHEN 1 THEN token_hash END, old_until = CASE ?1 WHEN 1 THEN ?2 END,
             old_used_at = NULL, token_hash = ?3, prefix = ?4, rotated_at = ?5 WHERE app_id = ?6 AND id = ?7`,
        )
        .run(overlap, at + overlapHours * HOUR, hash, prefix, at, appId, id);
      return Number(changes) > 0 ? { credential: get(appId, id)!, secret } : null;
    });

  const remove = (appId: string, id: string) =>
    Number(db.prepare("DELETE FROM backend_credentials WHERE app_id = ? AND id = ?").run(appId, id).changes) > 0;

  /** Whose secret it is, or null when it is of nobody. What it may write is another question. */
  const authenticate = (authorization: string | undefined): Sender | null => {
    const secret = /^Bearer (otlp_[\w-]{20,100})$/i.exec(authorization ?? "")?.[1];
    if (!secret) return null;
    const hash = sha256(secret);
    const current = q.byHash.get(hash) as CredentialRow | undefined;
    const row = current ?? (q.byOldHash.get(hash, now()) as CredentialRow | undefined);
    return row ? { ...row, old: current === undefined } : null;
  };

  return {
    list: (appId: string) => (q.all.all(appId) as CredentialRow[]).map(viewOf),
    get,
    create,
    rotate,
    change,
    remove,
    authenticate,
    mayWrite: (sender: Sender, signal: Signal) => (parse<Signal[]>(sender.signals) ?? []).includes(signal),
    exists: (id: string) => q.exists.get(id) !== undefined,
    /** False when it was revoked meanwhile, or may no longer write that. It only reads. */
    allows: (sender: Sender, signal: Signal) => q.allows.get(sender.id, signal) !== undefined,
    /** Writes down that it was used now, and with which of its secrets. False like `allows`. */
    use: (sender: Sender, signal: Signal) => Number((sender.old ? q.oldUsed : q.used).run(now(), sender.id, signal).changes) > 0,
    /** Whether another app may also write that. */
    others: (appId: string, signal: Signal) => q.others.get(appId, signal) !== undefined,
  };
};
export type BackendCredentials = ReturnType<typeof createBackendCredentials>;
