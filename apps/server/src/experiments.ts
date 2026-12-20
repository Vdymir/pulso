// Saved experiments: a flag key, its variants with their expected traffic weights, a primary goal and a run
// period, stored per app. Like cohorts, only the definition is stored: results are computed when they are read,
// with experiment() for conversion and revenue, a sample ratio mismatch (SRM) check against the expected weights
// and a verdict that never names a winner before the data is mature.
//
// Verdict rules, in order (also in docs/experiments.md):
//   1. srm          the SRM check ran and its p-value is below SRM_P_VALUE. Blocks every other conclusion.
//   2. collecting   any of: never started (draft, no run start); an expected variant has fewer than
//                   MIN_USERS_PER_ARM exposed users; the run has lasted less than MIN_RUN_DAYS; or it is still
//                   running before its planned end.
//   3. better/worse the 95% interval of some variant's difference with the control excludes 0. The experiment is
//                   "better" when at least one variant is better, "worse" when none is better and one is worse.
//   4. inconclusive every interval includes 0.
// Guardrails (guardrails.ts) never change the state: a variant that is significantly worse on one adds the
// "guardrail" reason, at any maturity, because their job is to stop harm early.
import { z } from "zod";
import { type DB, parse } from "./db.ts";
import { experiment, MIN_USERS_PER_ARM, sampleRatio } from "./experiment.ts";
import { DEFAULT_GUARDRAILS, type Guardrail, guardrailId, guardrails, guardrailSchema } from "./guardrails.ts";
import { DAY, nowMillis, shortId } from "./util.ts";

export const MAX_EXPERIMENTS = 200;
export const MAX_VARIANTS = 10;
/** A run shorter than this is never mature: it would miss weekly cycles and novelty effects. */
export const MIN_RUN_DAYS = 7;
export const STATUSES = ["draft", "running", "stopped"] as const;
export type Status = (typeof STATUSES)[number];

/** Same characters as flag keys. */
const flagKey = z.string().regex(/^[a-zA-Z0-9_.:-]{1,80}$/, "use 1-80 letters, digits or _ . : -");
/** A variant is the flag value as the SDK sends it in `experiment_exposure`, so it is always a string. */
const variantName = z.string().trim().min(1).max(200);
const instant = z.number().int().min(0).max(8_640_000_000_000_000).nullable().default(null);

export const variantSchema = z.object({
  name: variantName,
  /** Relative share of exposed users this variant should get: 50 and 50, or 1 and 1, mean an even split. */
  weight: z.number().positive().max(100),
});

export const experimentSchema = z
  .object({
    key: flagKey,
    name: z.string().trim().min(1).max(80),
    hypothesis: z.string().trim().max(1000).default(""),
    /** Defaults to the flag's default value when the variants come from it, else "control" or the first variant. */
    control: variantName.optional(),
    /** Defaults to the flag's rollout: its default value and its rollout value with their percentages. */
    variants: z.array(variantSchema).min(2).max(MAX_VARIANTS).optional(),
    goal: z.string().trim().min(1).max(120),
    /** Count conversions only this many hours after each user's first exposure. */
    windowHours: z.number().positive().max(8760).nullable().default(null),
    /** Planned run start and end, epoch milliseconds. */
    start: instant,
    end: instant,
    status: z.enum(STATUSES).default("draft"),
    /** Metrics a variant must not make worse. Defaults to crashes, errors, app.start latency and refunds. */
    guardrails: z.array(guardrailSchema).max(8).default(DEFAULT_GUARDRAILS),
  })
  .superRefine((e, ctx) => {
    const names = e.variants?.map((v) => v.name) ?? [];
    if (new Set(names).size !== names.length)
      ctx.addIssue({ code: "custom", path: ["variants"], message: "variant names must be unique" });
    if (e.variants && e.control !== undefined && !names.includes(e.control))
      ctx.addIssue({ code: "custom", path: ["control"], message: "the control must be one of the variants" });
    const ids = e.guardrails.map(guardrailId);
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: "custom", path: ["guardrails"], message: "each guardrail can be listed once" });
    if (e.start !== null && e.end !== null && e.start >= e.end)
      ctx.addIssue({ code: "custom", path: ["end"], message: "the end must be after the start" });
  });
export type ExperimentInput = z.infer<typeof experimentSchema>;

type Definition = {
  key: string;
  hypothesis: string;
  control: string;
  variants: { name: string; weight: number }[];
  goal: string;
  windowHours: number | null;
  start: number | null;
  end: number | null;
  guardrails: Guardrail[];
};

export interface SavedExperiment extends Definition {
  id: string;
  name: string;
  status: Status;
  /** When it last went from another status to running, and when it was stopped. Set by the server. */
  startedAt: number | null;
  stoppedAt: number | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

type Row = {
  id: string;
  name: string;
  definition: string;
  status: Status;
  started_at: number | null;
  stopped_at: number | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
};

const toExperiment = (r: Row): SavedExperiment => {
  const d = parse<Definition>(r.definition) as Definition;
  return {
    id: r.id,
    name: r.name,
    key: d.key,
    hypothesis: d.hypothesis,
    control: d.control,
    variants: d.variants,
    goal: d.goal,
    windowHours: d.windowHours,
    start: d.start,
    end: d.end,
    // Experiments saved before guardrails existed show the defaults.
    guardrails: d.guardrails ?? DEFAULT_GUARDRAILS,
    status: r.status,
    startedAt: r.started_at,
    stoppedAt: r.stopped_at,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
};

/** The two values of a flag's rollout and their percentages, as variants, or null when it has no usable rollout. */
export const variantsFromFlag = (flag: { defaultValue: unknown; rollout: { percentage: number; value: unknown } | null }) => {
  const r = flag.rollout;
  if (!r || r.percentage <= 0 || r.percentage >= 100 || String(r.value) === String(flag.defaultValue)) return null;
  return [
    { name: String(flag.defaultValue), weight: 100 - r.percentage },
    { name: String(r.value), weight: r.percentage },
  ];
};

export type VerdictState = "collecting" | "srm" | "inconclusive" | "better" | "worse";
/** Why the verdict is what it is. The dashboard turns each code into a sentence. */
export type Reason =
  | "not_started"
  | "few_users"
  | "too_short"
  | "before_planned_end"
  | "srm"
  | "srm_unchecked"
  | "unexpected_variants"
  | "stopped_early"
  | "guardrail";

export const createExperiments = (
  db: DB,
  options: {
    now?: () => number;
    /** The flag with this key, to take default variants from its rollout. */
    flag?: (
      appId: string,
      key: string,
    ) => { defaultValue: unknown; rollout: { percentage: number; value: unknown } | null } | null;
  } = {},
) => {
  const now = options.now ?? nowMillis;
  const q = {
    list: db.prepare("SELECT * FROM experiments WHERE app_id = ? ORDER BY created_at DESC, id"),
    get: db.prepare("SELECT * FROM experiments WHERE app_id = ? AND id = ?"),
    count: db.prepare("SELECT COUNT(*) n FROM experiments WHERE app_id = ?"),
    byName: db.prepare("SELECT id FROM experiments WHERE app_id = ? AND name = ? COLLATE NOCASE"),
    insert: db.prepare(
      `INSERT INTO experiments (id, app_id, name, definition, status, started_at, stopped_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    update: db.prepare(
      "UPDATE experiments SET name = ?, definition = ?, status = ?, started_at = ?, stopped_at = ?, updated_at = ? WHERE app_id = ? AND id = ?",
    ),
    delete: db.prepare("DELETE FROM experiments WHERE app_id = ? AND id = ?"),
  };

  const list = (appId: string) => (q.list.all(appId) as Row[]).map(toExperiment);
  const get = (appId: string, id: string) => {
    const row = q.get.get(appId, id) as Row | undefined;
    return row ? toExperiment(row) : null;
  };
  const nameTaken = (appId: string, name: string, except?: string) => {
    const row = q.byName.get(appId, name) as { id: string } | undefined;
    return !!row && row.id !== except;
  };
  const full = (appId: string) => Number((q.count.get(appId) as { n: number }).n) >= MAX_EXPERIMENTS;

  /** Fills in the variants and control the input left out, or explains why it cannot. */
  const resolve = (appId: string, input: ExperimentInput): { definition: Definition } | { problem: string } => {
    const fromFlag = input.variants
      ? null
      : variantsFromFlag(options.flag?.(appId, input.key) ?? { defaultValue: null, rollout: null });
    const variants = input.variants ?? fromFlag;
    if (!variants) return { problem: "variants: list the variants, the flag has no rollout to take them from" };
    const names = variants.map((v) => v.name);
    const control = input.control ?? (fromFlag ? names[0] : names.includes("control") ? "control" : names[0]);
    if (control === undefined || !names.includes(control)) return { problem: "control: the control must be one of the variants" };
    return {
      definition: {
        key: input.key,
        hypothesis: input.hypothesis,
        control,
        variants,
        goal: input.goal,
        windowHours: input.windowHours,
        start: input.start,
        end: input.end,
        guardrails: input.guardrails,
      },
    };
  };

  /** Status timestamps after a change: entering running (re)starts the run, entering stopped records when. */
  const transition = (status: Status, previous: SavedExperiment | null, at: number) => {
    // Resuming a stopped experiment continues the same run, so the first start is kept.
    if (status === "running") return { startedAt: previous?.startedAt ?? at, stoppedAt: null };
    if (status === "stopped")
      return { startedAt: previous?.startedAt ?? null, stoppedAt: previous?.status === "stopped" ? previous.stoppedAt : at };
    return { startedAt: previous?.startedAt ?? null, stoppedAt: null };
  };

  const create = (appId: string, name: string, status: Status, definition: Definition, createdBy: string | null) => {
    const id = shortId();
    const at = now();
    const t = transition(status, null, at);
    q.insert.run(id, appId, name, JSON.stringify(definition), status, t.startedAt, t.stoppedAt, createdBy, at, at);
    return get(appId, id) as SavedExperiment;
  };
  const update = (appId: string, previous: SavedExperiment, name: string, status: Status, definition: Definition) => {
    const at = now();
    const t = transition(status, previous, at);
    q.update.run(name, JSON.stringify(definition), status, t.startedAt, t.stoppedAt, at, appId, previous.id);
    return get(appId, previous.id) as SavedExperiment;
  };
  const remove = (appId: string, id: string) => q.delete.run(appId, id).changes > 0;

  /**
   * Results of a saved experiment: conversion and revenue per variant from experiment(), the SRM check and the
   * verdict. The run starts at the planned start, or when the experiment was started, and ends at the planned end
   * or when it was stopped, whichever comes first. A draft without a start reads the last `days` days.
   */
  const results = (appId: string, e: SavedExperiment, days = 30) => {
    const at = now();
    const runStart = e.start ?? e.startedAt;
    const ends = [e.end, e.stoppedAt].filter((x): x is number => x !== null);
    const runEnd = ends.length ? Math.min(...ends) : null;
    const until = Math.min(at, runEnd ?? at);
    const range = { from: at - days * DAY, to: at };
    const options = {
      start: runStart ?? undefined,
      end: runEnd ?? undefined,
      windowMs: e.windowHours === null ? undefined : e.windowHours * 3_600_000,
      control: e.control,
    };
    const arms = experiment(db, appId, e.key, e.goal, range, options);
    const guards = guardrails(
      db,
      appId,
      e.key,
      range,
      options,
      e.variants.map((v) => v.name),
      e.guardrails,
    );
    const srm = sampleRatio(arms, e.variants);
    const elapsedDays = runStart === null ? 0 : Math.max(0, until - runStart) / DAY;

    const reasons: Reason[] = [];
    if (e.status === "draft" || runStart === null) reasons.push("not_started");
    if (srm.variants.some((v) => v.users < MIN_USERS_PER_ARM)) reasons.push("few_users");
    if (elapsedDays < MIN_RUN_DAYS) reasons.push("too_short");
    if (e.status === "running" && e.end !== null && at < e.end) reasons.push("before_planned_end");
    const collecting = reasons.length > 0;
    if (srm.mismatch) reasons.unshift("srm");
    if (!srm.checked) reasons.push("srm_unchecked");
    if (srm.unexpected.length) reasons.push("unexpected_variants");
    if (e.status === "stopped" && e.end !== null && e.stoppedAt !== null && e.stoppedAt < e.end) reasons.push("stopped_early");
    if (guards.some((g) => g.worse.length > 0)) reasons.push("guardrail");

    const variants: Record<string, "better" | "worse" | "inconclusive"> = {};
    let state: VerdictState = srm.mismatch ? "srm" : collecting ? "collecting" : "inconclusive";
    let winner: string | null = null;
    if (state === "inconclusive") {
      for (const arm of arms) {
        if (!arm.vsControl) continue;
        variants[arm.variant] = arm.vsControl.low > 0 ? "better" : arm.vsControl.high < 0 ? "worse" : "inconclusive";
      }
      const better = arms.filter((a) => variants[a.variant] === "better").sort((a, b) => b.rate - a.rate);
      winner = better[0]?.variant ?? null;
      state = winner ? "better" : Object.values(variants).includes("worse") ? "worse" : "inconclusive";
    }
    return {
      experiment: e,
      run: {
        start: runStart,
        end: runEnd,
        elapsedDays,
        minDays: MIN_RUN_DAYS,
        minUsersPerArm: MIN_USERS_PER_ARM,
        computedAt: at,
      },
      arms,
      srm,
      guardrails: guards,
      verdict: { state, reasons, winner, variants },
    };
  };

  return { list, get, nameTaken, full, resolve, create, update, remove, results };
};
export type Experiments = ReturnType<typeof createExperiments>;
