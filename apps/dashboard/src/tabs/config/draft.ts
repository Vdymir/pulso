// The editable draft of one environment, its checks, publish patch and snapshot diff.
import { ApiError } from "../../api.ts";
import type {
  ConfigEnv,
  ConfigKey,
  ConfigPublishValue,
  ConfigSnapshot,
  ConfigSnapshotValue,
  ConfigType,
  ConfigValue,
} from "../../api.ts";
import { tr } from "../../locale.ts";

export const ENV_LABEL: Record<ConfigEnv, string> = {
  development: tr("Development", "Desarrollo"),
  preview: tr("Preview", "Vista previa"),
  production: tr("Production", "Producción"),
};

export const TYPE_LABEL: Record<ConfigType, string> = {
  boolean: tr("Boolean", "Booleano"),
  string: tr("Text", "Texto"),
  number: tr("Number", "Número"),
  json: tr("JSON", "JSON"),
};

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A 409 means someone published while this draft was being edited. */
export const isConflict = (err: unknown) => err instanceof ApiError && err.status === 409;

export interface DraftEntry {
  type: ConfigType;
  /** Text as typed; parsed by `parseValue` before publishing. */
  text: string;
  enabled: boolean;
}
export type Draft = Record<string, DraftEntry>;

export interface BaselineEntry {
  type: ConfigType;
  value: ConfigValue;
  enabled: boolean;
  /** False when the key is defined but not in the active snapshot. */
  present: boolean;
}

export const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameValue(item, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    return keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
  }
  return false;
};

/** The value shown by an input: pretty JSON, plain text for the rest. */
export const toText = (type: ConfigType, value: ConfigValue | undefined): string => {
  switch (type) {
    case "boolean":
      return value === true ? "true" : "false";
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? String(value) : "0";
    case "string":
      return typeof value === "string" ? value : value === null || value === undefined ? "" : (JSON.stringify(value) ?? "");
    case "json": {
      try {
        return JSON.stringify(value ?? null, null, 2) ?? "null";
      } catch {
        return "null";
      }
    }
  }
};

/** Parses what was typed as the key's type. JSON and numbers explain what is wrong. */
export const parseValue = (type: ConfigType, text: string): { value: ConfigValue } | { error: string } => {
  switch (type) {
    case "boolean":
      return { value: text === "true" };
    case "number": {
      const trimmed = text.trim();
      const parsed = Number(trimmed);
      if (trimmed === "" || !Number.isFinite(parsed)) return { error: tr("Enter a valid number.", "Escribe un número válido.") };
      return { value: parsed };
    }
    case "json":
      try {
        const value = JSON.parse(text) as ConfigValue;
        if (typeof value === "object" && value !== null) return { value };
        return { error: tr("Enter a JSON object or array.", "Escribe un objeto o una lista JSON.") };
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return { error: tr(`Invalid JSON: ${detail}`, `JSON no válido: ${detail}`) };
      }
    case "string":
      return { value: text };
  }
};

/** What an environment starts from: its active snapshot, or a key's default when absent. */
export const baselineOf = (keys: readonly ConfigKey[], snapshot: ConfigSnapshot | null): Record<string, BaselineEntry> => {
  const entries: Record<string, BaselineEntry> = {};
  for (const key of keys) {
    if (key.archived) continue;
    const published = snapshot?.values[key.key];
    entries[key.key] = published
      ? { type: key.type, value: published.value, enabled: published.enabled, present: true }
      : { type: key.type, value: key.defaultValue, enabled: true, present: false };
  }
  return entries;
};

export const draftOf = (keys: readonly ConfigKey[], snapshot: ConfigSnapshot | null): Draft => {
  const draft: Draft = {};
  for (const key of keys) {
    if (key.archived) continue;
    const base = baselineOf([key], snapshot)[key.key];
    if (!base) continue;
    draft[key.key] = { type: key.type, text: toText(key.type, base.value), enabled: base.enabled };
  }
  return draft;
};

/** Keeps edits to known keys while adding new keys and dropping archived ones. */
export const reconcileDraft = (previous: Draft, keys: readonly ConfigKey[], snapshot: ConfigSnapshot | null): Draft => {
  const next: Draft = {};
  for (const key of keys) {
    if (key.archived) continue;
    const existing = previous[key.key];
    if (existing && existing.type === key.type) {
      next[key.key] = existing;
    } else {
      const base = baselineOf([key], snapshot)[key.key];
      if (base) next[key.key] = { type: key.type, text: toText(key.type, base.value), enabled: base.enabled };
    }
  }
  return next;
};

export const sameDraft = (a: Draft, b: Draft) => {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    const left = a[key];
    const right = b[key];
    return left && right && left.type === right.type && left.text === right.text && left.enabled === right.enabled;
  });
};

export interface DraftChanges {
  /** Only the changed fields, ready for POST publish. */
  values: Record<string, ConfigPublishValue>;
  /** Parse problems by key. */
  errors: Record<string, string>;
  count: number;
}

export const changesOf = (keys: readonly ConfigKey[], snapshot: ConfigSnapshot | null, draft: Draft): DraftChanges => {
  const values: Record<string, ConfigPublishValue> = {};
  const errors: Record<string, string> = {};
  const baseline = baselineOf(keys, snapshot);
  let count = 0;
  for (const key of keys) {
    if (key.archived) continue;
    const entry = draft[key.key];
    const base = baseline[key.key];
    if (!entry || !base) continue;
    const parsed = parseValue(key.type, entry.text);
    if ("error" in parsed) {
      errors[key.key] = parsed.error;
      continue;
    }
    const valueChanged = !sameValue(parsed.value, base.value);
    const enabledChanged = entry.enabled !== base.enabled;
    if (!valueChanged && !enabledChanged) continue;
    const change: ConfigPublishValue = {};
    if (valueChanged) change.value = parsed.value;
    if (enabledChanged) change.enabled = entry.enabled;
    values[key.key] = change;
    count++;
  }
  return { values, errors, count };
};

/** What the next publish does besides the draft: adds the keys not published yet and removes the archived ones. */
export const pendingKeysOf = (keys: readonly ConfigKey[], snapshot: ConfigSnapshot | null) => {
  const published = (key: ConfigKey) => Object.hasOwn(snapshot?.values ?? {}, key.key);
  return {
    added: keys.filter((key) => !key.archived && !published(key)).map((key) => key.key),
    removed: keys.filter((key) => key.archived && published(key)).map((key) => key.key),
  };
};

/** The fields that differ between two snapshots, always from `before` to `after`. */
export type DiffKind = "added" | "removed" | "changed";
export interface DiffRow {
  key: string;
  kind: DiffKind;
  before?: ConfigSnapshotValue;
  after?: ConfigSnapshotValue;
  valueChanged: boolean;
  enabledChanged: boolean;
  typeChanged: boolean;
}

export const diffSnapshots = (before: ConfigSnapshot | null, after: ConfigSnapshot | null): DiffRow[] => {
  const left = before?.values ?? {};
  const right = after?.values ?? {};
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort((a, b) => a.localeCompare(b));
  const rows: DiffRow[] = [];
  for (const key of keys) {
    const old = left[key];
    const next = right[key];
    if (!old && next) {
      rows.push({ key, kind: "added", after: next, valueChanged: true, enabledChanged: false, typeChanged: false });
      continue;
    }
    if (old && !next) {
      rows.push({ key, kind: "removed", before: old, valueChanged: true, enabledChanged: false, typeChanged: false });
      continue;
    }
    if (!old || !next) continue;
    const valueChanged = !sameValue(old.value, next.value);
    const enabledChanged = old.enabled !== next.enabled;
    const typeChanged = old.type !== next.type;
    if (!valueChanged && !enabledChanged && !typeChanged) continue;
    rows.push({ key, kind: "changed", before: old, after: next, valueChanged, enabledChanged, typeChanged });
  }
  return rows;
};

/** Formats a value for tables and diffs without losing its type. */
export const formatValue = (type: ConfigType, value: ConfigValue | undefined): string => {
  if (type === "string") return JSON.stringify(value ?? "");
  if (type === "json") {
    try {
      return JSON.stringify(value ?? null);
    } catch {
      return tr("(invalid JSON)", "(JSON no válido)");
    }
  }
  if (type === "number") return typeof value === "number" ? String(value) : "0";
  return value === true ? "true" : "false";
};
