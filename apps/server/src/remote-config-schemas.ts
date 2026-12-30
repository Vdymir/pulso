import { z } from "zod";

export const CONFIG_ENV_NAMES = ["development", "preview", "production"] as const;
export type ConfigEnv = (typeof CONFIG_ENV_NAMES)[number];

/** URL aliases accepted by the admin API. Canonical names are also accepted. */
const ENV_ALIASES: Record<string, ConfigEnv> = {
  dev: "development",
  development: "development",
  preview: "preview",
  prod: "production",
  production: "production",
};

export const configEnv = (raw: string): ConfigEnv | null => ENV_ALIASES[raw.toLowerCase()] ?? null;

export const CONFIG_KEY_TYPES = ["boolean", "string", "number", "json"] as const;
export type ConfigKeyType = (typeof CONFIG_KEY_TYPES)[number];

export const CONFIG_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{1,80}$/;
export const CONFIG_KEY_MAX = 80;
export const CONFIG_MAX_SNAPSHOT_BYTES = 64 * 1024;
export const CONFIG_MESSAGE_MAX = 500;
export const CONFIG_DESCRIPTION_MAX = 500;

export const configKeyNameSchema = z.string().regex(CONFIG_KEY_PATTERN, "Invalid key (letters, numbers, _ . : -)");

/** SDKs have their own getters for booleans, strings and numbers, so a JSON value is always an object or an array. */
export const CONFIG_JSON_MESSAGE = "JSON value must be an object or an array";
const jsonContainer = z.union([z.record(z.string(), z.json()), z.array(z.json())], { error: CONFIG_JSON_MESSAGE });

const finiteNumber = z.number().refine(Number.isFinite, "Number must be finite");

export const configKeySchema = z.discriminatedUnion("type", [
  z.object({
    key: configKeyNameSchema,
    type: z.literal("boolean"),
    defaultValue: z.boolean(),
    description: z.string().max(CONFIG_DESCRIPTION_MAX).optional(),
    archived: z.boolean().optional(),
  }),
  z.object({
    key: configKeyNameSchema,
    type: z.literal("string"),
    defaultValue: z.string(),
    description: z.string().max(CONFIG_DESCRIPTION_MAX).optional(),
    archived: z.boolean().optional(),
  }),
  z.object({
    key: configKeyNameSchema,
    type: z.literal("number"),
    defaultValue: finiteNumber,
    description: z.string().max(CONFIG_DESCRIPTION_MAX).optional(),
    archived: z.boolean().optional(),
  }),
  z.object({
    key: configKeyNameSchema,
    type: z.literal("json"),
    defaultValue: jsonContainer,
    description: z.string().max(CONFIG_DESCRIPTION_MAX).optional(),
    archived: z.boolean().optional(),
  }),
]);

export type ConfigKeyInput = z.infer<typeof configKeySchema>;

export const configKeyPatchSchema = z.object({
  type: z.enum(CONFIG_KEY_TYPES).optional(),
  defaultValue: z.json().optional(),
  description: z.string().max(CONFIG_DESCRIPTION_MAX).nullable().optional(),
  archived: z.boolean().optional(),
  expectedRevision: z.number().int().min(1).optional(),
});

export type ConfigKeyPatch = z.infer<typeof configKeyPatchSchema>;

export const configPublishEntrySchema = z.object({
  value: z.json().optional(),
  enabled: z.boolean().optional(),
});

export const configPublishSchema = z.object({
  values: z.record(configKeyNameSchema, configPublishEntrySchema),
  message: z.string().max(CONFIG_MESSAGE_MAX).optional(),
  /** Optimistic concurrency: reject if the environment's active version is not this one. */
  expectedVersion: z.number().int().min(0).optional(),
});

export type ConfigPublishInput = z.infer<typeof configPublishSchema>;

export const configRollbackSchema = z.object({
  toVersion: z.number().int().min(0),
  message: z.string().max(CONFIG_MESSAGE_MAX).optional(),
  /** Optimistic concurrency: reject if the environment's active version is not this one. */
  expectedVersion: z.number().int().min(0).optional(),
});

export type ConfigRollbackInput = z.infer<typeof configRollbackSchema>;

export const configPublicKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
});

export const configValueSchema = z.object({
  type: z.enum(CONFIG_KEY_TYPES),
  value: z.json(),
});

export const configSnapshotEntrySchema = z.object({
  type: z.enum(CONFIG_KEY_TYPES),
  value: z.json(),
  enabled: z.boolean(),
});

/** SDK response: only enabled values, without the enabled flag. */
export const configSdkSchema = z.object({
  version: z.number().int().min(0),
  values: z.record(configKeyNameSchema, configValueSchema),
});

/** Internal/admin snapshot: every key in the version, including disabled ones. */
export const configSnapshotSchema = z.object({
  version: z.number().int().min(0),
  values: z.record(configKeyNameSchema, configSnapshotEntrySchema),
});

/** Whether a parsed JSON value is valid for a config key type. */
export const configValueValid = (type: ConfigKeyType, value: unknown): boolean => {
  if (type === "boolean") return typeof value === "boolean";
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === "object" && value !== null && isJsonValue(value);
};

/** What a value of this type has to be, for error messages. */
export const configTypeLabel = (type: ConfigKeyType): string => (type === "json" ? "json (an object or an array)" : type);

const isJsonValue = (value: unknown, depth = 0): boolean => {
  if (depth > 128) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(value as Record<string, unknown>).every((item) => isJsonValue(item, depth + 1));
  }
  return false;
};
