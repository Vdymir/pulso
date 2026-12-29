// What backends send their telemetry with. It only writes, for one app and one environment, and opens no route of the API. The
// public keys of the apps, the tokens of the API and the credentials of the probes do not work here.
import { BACKEND_LIMITS as LIMITS, type BackendCredential, type BackendCredentialInput } from "./backend-trace-schemas.ts";
import { type DB, parse, tx } from "./db.ts";
import { sha256, shortId, token } from "./util.ts";

const HOUR = 3_600_000;
export type Signal = "traces";
export type CredentialRow = {
  id: string;
  app_id: string;
  name: string;
  environment: string;
  service: string | null;
  signals: string;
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

export const createBackendCredentials = (db: DB, now: () => number) => {
  const q = {
    all: db.prepare("SELECT * FROM backend_credentials WHERE app_id = ? ORDER BY created_at, id"),
    one: db.prepare("SELECT * FROM backend_credentials WHERE app_id = ? AND id = ?"),
    byHash: db.prepare("SELECT * FROM backend_credentials WHERE token_hash = ?"),
    byOldHash: db.prepare("SELECT * FROM backend_credentials WHERE old_hash = ? AND old_until > ?"),
    used: db.prepare("UPDATE backend_credentials SET last_used_at = ? WHERE id = ?"),
    oldUsed: db.prepare("UPDATE backend_credentials SET old_used_at = ?1, last_used_at = ?1 WHERE id = ?2"),
  };
  const viewOf = (c: CredentialRow): BackendCredential => ({
    id: c.id,
    name: c.name,
    environment: c.environment,
    service: c.service,
    signals: parse<Signal[]>(c.signals) ?? [],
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
        `INSERT INTO backend_credentials (id, app_id, name, environment, service, token_hash, prefix, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, appId, input.name, input.environment, input.service, hash, prefix, by, now());
      return { credential: get(appId, id)!, secret };
    });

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

  /** Whose secret it is, or null when it is of nobody or may not write that. */
  const authenticate = (authorization: string | undefined, signal: Signal): Sender | null => {
    const secret = /^Bearer (otlp_[\w-]{20,100})$/i.exec(authorization ?? "")?.[1];
    if (!secret) return null;
    const hash = sha256(secret);
    const current = q.byHash.get(hash) as CredentialRow | undefined;
    const row = current ?? (q.byOldHash.get(hash, now()) as CredentialRow | undefined);
    return row && (parse<Signal[]>(row.signals) ?? []).includes(signal) ? { ...row, old: current === undefined } : null;
  };

  return {
    list: (appId: string) => (q.all.all(appId) as CredentialRow[]).map(viewOf),
    get,
    create,
    rotate,
    remove,
    authenticate,
    /** False when it was revoked meanwhile. */
    use: (sender: Sender) => Number((sender.old ? q.oldUsed : q.used).run(now(), sender.id).changes) > 0,
  };
};
export type BackendCredentials = ReturnType<typeof createBackendCredentials>;
