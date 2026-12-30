import type { Audit, AuditActor } from "./audit.ts";
import { type DB, parse, tx } from "./db.ts";
import {
  CONFIG_KEY_PATTERN,
  CONFIG_MAX_SNAPSHOT_BYTES,
  configEnv,
  type ConfigEnv,
  type ConfigKeyInput,
  type ConfigKeyPatch,
  type ConfigKeyType,
  configTypeLabel,
  configValueValid,
  type ConfigPublishInput,
  type ConfigRollbackInput,
} from "./remote-config-schemas.ts";
import { nowMillis, sha256, shortId, token } from "./util.ts";

export interface ConfigKey {
  key: string;
  type: ConfigKeyType;
  defaultValue: unknown;
  description?: string;
  archived: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface ConfigSnapshotEntry {
  type: ConfigKeyType;
  value: unknown;
  enabled: boolean;
}

export interface ConfigSnapshot {
  version: number;
  values: Record<string, ConfigSnapshotEntry>;
}

export interface ConfigVersion {
  version: number;
  values: Record<string, ConfigSnapshotEntry>;
  message: string | null;
  createdAt: number | null;
  rollbackOf?: number;
}

export interface ConfigRollbackResult extends ConfigVersion {
  /** Keys present in the restored snapshot whose definition is currently archived. */
  archivedKeys?: string[];
}

export interface ConfigVersionSummary {
  version: number;
  message: string | null;
  createdAt: number;
  rollbackOf?: number;
}

export interface ConfigPublicKey {
  id: string;
  env: ConfigEnv;
  name: string | null;
  createdAt: number;
  createdBy: string | null;
}

export interface CreatedConfigPublicKey {
  id: string;
  key: string;
  env: ConfigEnv;
  name: string | null;
  createdAt: number;
}

export type ConfigError = {
  ok: false;
  status: 400 | 404 | 409 | 413;
  error: string;
  currentVersion?: number;
  currentRevision?: number;
};

export type ConfigResult<T> = { ok: true; value: T } | ConfigError;

const ok = <T>(value: T): ConfigResult<T> => ({ ok: true, value });
const fail = (
  status: ConfigError["status"],
  error: string,
  extra: Pick<ConfigError, "currentVersion" | "currentRevision"> = {},
): ConfigError => ({ ok: false, status, error, ...extra });

type ConfigKeyRow = {
  key: string;
  type: ConfigKeyType;
  default_value: string;
  description: string | null;
  archived: number;
  revision: number;
  created_at: number;
  updated_at: number;
};

type ConfigVersionRow = {
  version: number;
  snapshot: string;
  message: string | null;
  rollback_of: number | null;
  created_at: number;
};

const ZERO: ConfigSnapshot = { version: 0, values: {} };

const toKey = (row: ConfigKeyRow): ConfigKey => ({
  key: row.key,
  type: row.type,
  defaultValue: parse(row.default_value),
  ...(row.description !== null ? { description: row.description } : {}),
  archived: row.archived === 1,
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toVersion = (row: ConfigVersionRow): ConfigVersion => {
  const snapshot = parse<ConfigSnapshot>(row.snapshot);
  return {
    version: snapshot?.version ?? row.version,
    values: snapshot?.values ?? {},
    message: row.message,
    createdAt: row.created_at,
    ...(row.rollback_of !== null ? { rollbackOf: row.rollback_of } : {}),
  };
};

const bytesOf = (text: string) => new TextEncoder().encode(text).byteLength;
const cleanMessage = (message: string | undefined): string | null => {
  const value = message?.trim();
  return value ? value : null;
};
const cleanDescription = (description: string | null | undefined): string | null =>
  description !== undefined && description !== null && description.trim() !== "" ? description : null;

const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameValue(item, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
    );
  }
  return false;
};

/** Stable ETag for the public SDK response. */
export const configEtag = (config: { version: number; values: Record<string, unknown> }) => `"${sha256(JSON.stringify(config))}"`;

/** ETag matches If-None-Match, accepting weak tags and comma-separated lists. */
export const etagMatches = (ifNoneMatch: string | undefined, etag: string): boolean => {
  if (!ifNoneMatch) return false;
  const bare = (tag: string) => tag.trim().replace(/^W\//, "");
  const target = bare(etag);
  return ifNoneMatch.split(",").some((tag) => {
    const value = tag.trim();
    return value === "*" || bare(value) === target;
  });
};

export const createRemoteConfig = (db: DB, options: { now?: () => number; audit?: Pick<Audit, "record"> } = {}) => {
  const now = options.now ?? nowMillis;
  const audit = options.audit;

  const keyRows = db.prepare("SELECT * FROM config_keys WHERE app_id = ? ORDER BY key");
  const keyRow = db.prepare("SELECT * FROM config_keys WHERE app_id = ? AND key = ?");
  const insertKey = db.prepare(
    `INSERT INTO config_keys (app_id, key, type, default_value, description, archived, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  const updateKeyRow = db.prepare(
    `UPDATE config_keys SET default_value = ?, description = ?, archived = ?, revision = revision + 1, updated_at = ?
     WHERE app_id = ? AND key = ?`,
  );

  const activeRow = db.prepare("SELECT active_version FROM config_envs WHERE app_id = ? AND env = ?");
  const setActive = db.prepare(
    `INSERT INTO config_envs (app_id, env, active_version, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (app_id, env) DO UPDATE SET active_version = excluded.active_version, updated_at = excluded.updated_at`,
  );
  const versionRows = db.prepare(
    "SELECT version, message, rollback_of, created_at FROM config_versions WHERE app_id = ? AND env = ? ORDER BY version DESC",
  );
  const versionRow = db.prepare("SELECT * FROM config_versions WHERE app_id = ? AND env = ? AND version = ?");
  const insertVersion = db.prepare(
    `INSERT INTO config_versions (app_id, env, version, snapshot, message, rollback_of, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const publicKeyRows = db.prepare(
    "SELECT id, env, name, created_at, created_by FROM config_public_keys WHERE app_id = ? AND env = ? AND revoked_at IS NULL ORDER BY created_at DESC, id",
  );
  const insertPublicKey = db.prepare(
    `INSERT INTO config_public_keys (id, app_id, env, key_hash, name, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const revokePublicKeyRow = db.prepare(
    "UPDATE config_public_keys SET revoked_at = ?, revoked_by = ? WHERE id = ? AND app_id = ? AND env = ? AND revoked_at IS NULL",
  );
  const publicKeyByHash = db.prepare("SELECT app_id, env FROM config_public_keys WHERE key_hash = ? AND revoked_at IS NULL");

  const activeVersionNumber = (appId: string, env: ConfigEnv): number => {
    const row = activeRow.get(appId, env) as { active_version: number } | undefined;
    return row?.active_version ?? 0;
  };

  const activeVersion = (appId: string, env: ConfigEnv): ConfigVersion => {
    const version = activeVersionNumber(appId, env);
    if (version === 0) return { version: 0, values: {}, message: null, createdAt: null };
    const row = versionRow.get(appId, env, version) as ConfigVersionRow | undefined;
    return row ? toVersion(row) : { version: 0, values: {}, message: null, createdAt: null };
  };

  const listKeys = (appId: string): ConfigKey[] => (keyRows.all(appId) as ConfigKeyRow[]).map(toKey);

  const createKey = (appId: string, input: ConfigKeyInput): ConfigResult<ConfigKey> => {
    if (!CONFIG_KEY_PATTERN.test(input.key)) return fail(400, "Invalid key (letters, numbers, _ . : -)");
    if (!configValueValid(input.type, input.defaultValue))
      return fail(400, `Default value must be a valid ${configTypeLabel(input.type)}`);
    if (keyRow.get(appId, input.key)) return fail(409, "Config key already exists");
    const at = now();
    insertKey.run(
      appId,
      input.key,
      input.type,
      JSON.stringify(input.defaultValue),
      cleanDescription(input.description),
      input.archived ? 1 : 0,
      at,
      at,
    );
    return ok(toKey(keyRow.get(appId, input.key) as ConfigKeyRow));
  };

  const updateKey = (appId: string, key: string, input: ConfigKeyPatch): ConfigResult<ConfigKey> =>
    tx(db, () => {
      const previous = keyRow.get(appId, key) as ConfigKeyRow | undefined;
      if (!previous) return fail(404, "not found");
      if (input.expectedRevision !== undefined && input.expectedRevision !== previous.revision)
        return fail(409, "Config key changed since you opened it", { currentRevision: previous.revision });
      if (input.type !== undefined && input.type !== previous.type) return fail(400, "Config key type is immutable");
      const previousDefault = parse(previous.default_value);
      const nextDefault = input.defaultValue !== undefined ? input.defaultValue : previousDefault;
      if (!configValueValid(previous.type, nextDefault))
        return fail(400, `Default value must be a valid ${configTypeLabel(previous.type)}`);
      const description = input.description !== undefined ? cleanDescription(input.description) : previous.description;
      const archived = input.archived !== undefined ? input.archived : previous.archived === 1;
      const changed =
        !sameValue(nextDefault, previousDefault) ||
        description !== previous.description ||
        archived !== (previous.archived === 1);
      if (changed) {
        updateKeyRow.run(JSON.stringify(nextDefault), description, archived ? 1 : 0, now(), appId, key);
      }
      return ok(toKey(keyRow.get(appId, key) as ConfigKeyRow));
    });

  const listVersions = (appId: string, env: ConfigEnv): ConfigVersionSummary[] =>
    (
      versionRows.all(appId, env) as { version: number; message: string | null; rollback_of: number | null; created_at: number }[]
    ).map((row) => ({
      version: row.version,
      message: row.message,
      createdAt: row.created_at,
      ...(row.rollback_of !== null ? { rollbackOf: row.rollback_of } : {}),
    }));

  const getVersion = (appId: string, env: ConfigEnv, version: number): ConfigVersion | null => {
    if (version === 0) return { version: 0, values: {}, message: null, createdAt: null };
    const row = versionRow.get(appId, env, version) as ConfigVersionRow | undefined;
    return row ? toVersion(row) : null;
  };

  const recordAudit = (
    action: string,
    actor: AuditActor,
    appId: string,
    target: string,
    details: Record<string, unknown>,
    client: string | undefined,
  ) => {
    audit?.record({ action, actor, appId, target, details, client });
  };

  const publish = (
    appId: string,
    envInput: string,
    input: ConfigPublishInput,
    actor: AuditActor,
    client?: string,
  ): ConfigResult<ConfigVersion> => {
    const env = configEnv(envInput);
    if (!env) return fail(400, "Unknown environment");
    return tx(db, () => {
      const current = activeVersionNumber(appId, env);
      if (input.expectedVersion !== undefined && input.expectedVersion !== current)
        return fail(409, "Configuration changed since you opened it", { currentVersion: current });
      const defs = keyRows.all(appId) as ConfigKeyRow[];
      const byKey = new Map(defs.map((def) => [def.key, def]));
      for (const [key, entry] of Object.entries(input.values)) {
        const def = byKey.get(key);
        if (!def) return fail(400, `Unknown config key: ${key}`);
        if (def.archived === 1) return fail(400, `Config key ${key} is archived`);
        if (entry.value !== undefined && !configValueValid(def.type, entry.value))
          return fail(400, `Invalid value for config key ${key}: expected ${configTypeLabel(def.type)}`);
      }
      const currentSnapshot = activeVersion(appId, env);
      const entries: [string, ConfigSnapshotEntry][] = [];
      for (const def of defs) {
        if (def.archived === 1) continue;
        const prior = Object.hasOwn(currentSnapshot.values, def.key) ? currentSnapshot.values[def.key] : undefined;
        const patch = Object.hasOwn(input.values, def.key) ? input.values[def.key] : undefined;
        const fallbackValue = prior ? prior.value : parse(def.default_value);
        const value = patch?.value !== undefined ? patch.value : fallbackValue;
        if (!configValueValid(def.type, value)) {
          return fail(
            400,
            prior
              ? `Invalid value for config key ${def.key}: expected ${configTypeLabel(def.type)}`
              : `Invalid default value for config key ${def.key}: expected ${configTypeLabel(def.type)}`,
          );
        }
        const enabled = patch?.enabled !== undefined ? patch.enabled : (prior?.enabled ?? true);
        entries.push([def.key, { type: def.type, value, enabled }]);
      }
      const version = current + 1;
      const snapshot: ConfigSnapshot = { version, values: Object.fromEntries(entries) };
      const serialized = JSON.stringify(snapshot);
      if (bytesOf(serialized) > CONFIG_MAX_SNAPSHOT_BYTES) return fail(413, "Published configuration exceeds 64 KiB");
      const message = cleanMessage(input.message);
      const at = now();
      insertVersion.run(appId, env, version, serialized, message, null, actor?.id ?? null, at);
      setActive.run(appId, env, version, at);
      recordAudit(
        "config.publish",
        actor,
        appId,
        `${env}@${version}`,
        {
          env,
          version,
          previousVersion: current,
          keys: entries.length,
          enabled: entries.filter(([, entry]) => entry.enabled).length,
          ...(message ? { message } : {}),
        },
        client,
      );
      return ok({ version, values: snapshot.values, message, createdAt: at });
    });
  };

  const rollback = (
    appId: string,
    envInput: string,
    input: ConfigRollbackInput,
    actor: AuditActor,
    client?: string,
  ): ConfigResult<ConfigRollbackResult> => {
    const env = configEnv(envInput);
    if (!env) return fail(400, "Unknown environment");
    return tx(db, () => {
      const current = activeVersionNumber(appId, env);
      if (input.expectedVersion !== undefined && input.expectedVersion !== current)
        return fail(409, "Configuration changed since you opened it", { currentVersion: current });
      const source =
        input.toVersion === 0
          ? ZERO
          : (() => {
              const row = versionRow.get(appId, env, input.toVersion) as ConfigVersionRow | undefined;
              return row ? parse<ConfigSnapshot>(row.snapshot) : null;
            })();
      if (!source || typeof source.values !== "object" || source.values === null) return fail(404, "Version not found");
      const version = current + 1;
      const snapshot: ConfigSnapshot = {
        version,
        values: Object.fromEntries(
          Object.entries(source.values).map(([key, entry]) => [
            key,
            { type: entry.type, value: entry.value, enabled: entry.enabled },
          ]),
        ),
      };
      const serialized = JSON.stringify(snapshot);
      if (bytesOf(serialized) > CONFIG_MAX_SNAPSHOT_BYTES) return fail(413, "Published configuration exceeds 64 KiB");
      const message = cleanMessage(input.message);
      const at = now();
      const defs = new Map((keyRows.all(appId) as ConfigKeyRow[]).map((def) => [def.key, def]));
      const archivedKeys = Object.keys(snapshot.values)
        .filter((key) => defs.get(key)?.archived === 1)
        .sort();
      insertVersion.run(appId, env, version, serialized, message, input.toVersion, actor?.id ?? null, at);
      setActive.run(appId, env, version, at);
      recordAudit(
        "config.rollback",
        actor,
        appId,
        `${env}@${version}`,
        {
          env,
          version,
          previousVersion: current,
          toVersion: input.toVersion,
          keys: Object.keys(snapshot.values).length,
          ...(archivedKeys.length ? { archivedKeys } : {}),
          ...(message ? { message } : {}),
        },
        client,
      );
      return ok({
        version,
        values: snapshot.values,
        message,
        createdAt: at,
        rollbackOf: input.toVersion,
        ...(archivedKeys.length ? { archivedKeys } : {}),
      });
    });
  };

  const listPublicKeys = (appId: string, envInput: string): ConfigResult<ConfigPublicKey[]> => {
    const env = configEnv(envInput);
    if (!env) return fail(400, "Unknown environment");
    const rows = publicKeyRows.all(appId, env) as {
      id: string;
      env: ConfigEnv;
      name: string | null;
      created_at: number;
      created_by: string | null;
    }[];
    return ok(
      rows.map((row) => ({
        id: row.id,
        env: row.env,
        name: row.name,
        createdAt: row.created_at,
        createdBy: row.created_by,
      })),
    );
  };

  const createPublicKey = (
    appId: string,
    envInput: string,
    input: { name?: string | undefined },
    actor: AuditActor,
  ): ConfigResult<CreatedConfigPublicKey> => {
    const env = configEnv(envInput);
    if (!env) return fail(400, "Unknown environment");
    const raw = token("pck_", 24);
    const id = shortId();
    const at = now();
    const name = input.name?.trim() || null;
    insertPublicKey.run(id, appId, env, sha256(raw), name, actor?.id ?? null, at);
    return ok({ id, key: raw, env, name, createdAt: at });
  };

  const revokePublicKey = (appId: string, envInput: string, keyId: string, actor: AuditActor): ConfigResult<true> => {
    const env = configEnv(envInput);
    if (!env) return fail(400, "Unknown environment");
    const changed = revokePublicKeyRow.run(now(), actor?.id ?? null, keyId, appId, env).changes;
    return changed > 0 ? ok(true) : fail(404, "not found");
  };

  /** Resolves a public config key and returns only enabled values, or null for unknown/revoked keys. */
  const publicConfig = (
    rawKey: string | undefined,
  ): { version: number; values: Record<string, { type: ConfigKeyType; value: unknown }> } | null => {
    if (!rawKey || !rawKey.startsWith("pck_") || rawKey.length > 200) return null;
    const target = publicKeyByHash.get(sha256(rawKey)) as { app_id: string; env: ConfigEnv } | undefined;
    if (!target) return null;
    const current = activeVersion(target.app_id, target.env);
    const entries: [string, { type: ConfigKeyType; value: unknown }][] = [];
    for (const [key, entry] of Object.entries(current.values)) {
      if (entry.enabled === true) entries.push([key, { type: entry.type, value: entry.value }]);
    }
    return { version: current.version, values: Object.fromEntries(entries) };
  };

  return {
    listKeys,
    createKey,
    updateKey,
    listVersions,
    getVersion,
    activeVersion,
    publish,
    rollback,
    listPublicKeys,
    createPublicKey,
    revokePublicKey,
    publicConfig,
  };
};

export type RemoteConfig = ReturnType<typeof createRemoteConfig>;
