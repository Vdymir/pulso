import { z } from "zod";
import { bucket, compareVersions, sha1 } from "./util.ts";

export const flagValue = z.union([z.boolean(), z.string().max(500), z.number()]);
export type FlagValue = z.infer<typeof flagValue>;

export const conditionSchema = z.object({
  attr: z.string().min(1).max(80),
  op: z.enum(["eq", "neq", "in", "not_in", "contains", "gte", "lte", "version_gte", "version_lt"]),
  value: z.union([z.string().max(2000), z.number(), z.array(z.string().max(200)).max(500)]),
});

export const flagSchema = z
  .object({
    type: z.enum(["boolean", "string", "number"]),
    defaultValue: flagValue,
    enabled: z.boolean().default(true),
    description: z.string().max(500).optional(),
    /** La primera regla cuyas condiciones se cumplen todas decide el valor. */
    rules: z
      .array(z.object({ conditions: z.array(conditionSchema).max(20), value: flagValue }))
      .max(50)
      .default([]),
    /** Reparto gradual por usuario (o id anónimo): `percentage` % recibe `value`. */
    rollout: z
      .object({ percentage: z.number().min(0).max(100), value: flagValue })
      .nullable()
      .default(null),
  })
  .superRefine((f, ctx) => {
    const values = [f.defaultValue, ...f.rules.map((r) => r.value), ...(f.rollout ? [f.rollout.value] : [])];
    if (values.some((v) => typeof v !== f.type)) ctx.addIssue({ code: "custom", message: `All values must have type ${f.type}` });
  });

export type FlagDef = z.infer<typeof flagSchema> & { key: string };
export type EvalContext = Record<string, string | undefined>;

const matches = (cond: z.infer<typeof conditionSchema>, ctx: EvalContext): boolean => {
  const actual = ctx[cond.attr];
  const list = Array.isArray(cond.value)
    ? cond.value
    : String(cond.value)
        .split(",")
        .map((s) => s.trim());
  switch (cond.op) {
    case "eq":
      return actual !== undefined && actual === String(cond.value);
    case "neq":
      return actual !== String(cond.value);
    case "in":
      return actual !== undefined && list.includes(actual);
    case "not_in":
      return actual === undefined || !list.includes(actual);
    case "contains":
      return actual !== undefined && actual.includes(String(cond.value));
    case "gte":
      return actual !== undefined && Number(actual) >= Number(cond.value);
    case "lte":
      return actual !== undefined && Number(actual) <= Number(cond.value);
    case "version_gte":
      return actual !== undefined && compareVersions(actual, String(cond.value)) >= 0;
    case "version_lt":
      return actual !== undefined && compareVersions(actual, String(cond.value)) < 0;
  }
};

export const evaluateFlag = (flag: FlagDef, ctx: EvalContext): FlagValue => {
  if (!flag.enabled) return flag.defaultValue;
  for (const rule of flag.rules) if (rule.conditions.every((c) => matches(c, ctx))) return rule.value;
  const unit = ctx.userId ?? ctx.anonymousId;
  if (flag.rollout && unit && bucket(`${flag.key}:${unit}`) < flag.rollout.percentage) return flag.rollout.value;
  return flag.defaultValue;
};

export const evaluateAll = (flags: FlagDef[], ctx: EvalContext) => {
  const out: Record<string, FlagValue> = {};
  for (const f of flags) out[f.key] = evaluateFlag(f, ctx);
  return { flags: out, etag: sha1(JSON.stringify(out)).slice(0, 16) };
};
