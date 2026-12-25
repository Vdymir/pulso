// Saved experiments (apps/server/src/experiments.ts).

export type ExperimentStatus = "draft" | "running" | "stopped";
export type Guardrail = { type: "crashes" } | { type: "errors" } | { type: "latency"; name: string } | { type: "refunds" };

/** What POST and PUT /api/apps/:appId/experiments/saved take. */
export interface ExperimentInput {
  key: string;
  name: string;
  hypothesis: string;
  /** Left out, the server takes it from the flag rollout, or uses "control" or the first variant. */
  control?: string;
  /** Left out, the server takes them from the flag rollout. */
  variants?: { name: string; weight: number }[];
  goal: string;
  windowHours: number | null;
  /** Planned run, epoch milliseconds. */
  start: number | null;
  end: number | null;
  status: ExperimentStatus;
  /** Left out, the server shows crashes, errors, app.start latency and refunds. */
  guardrails?: Guardrail[];
}

export interface SavedExperiment extends Required<ExperimentInput> {
  id: string;
  startedAt: number | null;
  stoppedAt: number | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ExperimentComparison {
  control: string;
  difference: number;
  low: number;
  high: number;
  relativeLift: number | null;
  significant: boolean;
  lowSample: boolean;
  arpuDifference: number;
  arpuLow: number;
  arpuHigh: number;
}

/** One variant, as GET /api/apps/:appId/experiments and the saved results return it. */
export interface ExperimentArm {
  variant: string;
  users: number;
  converted: number;
  rate: number;
  low: number;
  high: number;
  revenue: number;
  arpu: number;
  crossovers?: number;
  isControl?: boolean;
  vsControl?: ExperimentComparison | null;
}

export type VerdictState = "collecting" | "srm" | "inconclusive" | "better" | "worse";
export type VerdictReason =
  | "not_started"
  | "few_users"
  | "too_short"
  | "before_planned_end"
  | "srm"
  | "srm_unchecked"
  | "unexpected_variants"
  | "stopped_early"
  | "guardrail";

/** One variant of a guardrail: `count` of `n` users (payers for refunds) with a 95% Wilson interval. */
export interface GuardrailVariant {
  variant: string;
  isControl: boolean;
  n: number;
  count: number;
  rate: number | null;
  low: number | null;
  high: number | null;
  /** Difference with the control and its 95% Newcombe interval. */
  vsControl: { difference: number; low: number; high: number; lowSample: boolean } | null;
  /** The interval of the difference is entirely above zero. */
  worse: boolean;
  /** Crashes: sessions overlapping the users' windows and how many crashed. */
  sessions?: number;
  crashedSessions?: number;
  sessionRate?: number | null;
  /** Latency: measurements, their p75 in ms and its difference with the control's. */
  measurements?: number;
  p75?: number | null;
  p75Difference?: number | null;
}

export interface GuardrailResult {
  type: Guardrail["type"];
  /** Latency: the perf measurement name. */
  name?: string;
  unit: "users" | "payers";
  /** Latency: the control's p75, above which a user's median counts as slow. */
  threshold?: number | null;
  variants: GuardrailVariant[];
  /** Variants significantly worse than the control. */
  worse: string[];
}

/** What GET /api/apps/:appId/experiments/saved/:id/results returns. */
export interface ExperimentResults {
  experiment: SavedExperiment;
  run: {
    start: number | null;
    end: number | null;
    elapsedDays: number;
    minDays: number;
    minUsersPerArm: number;
    computedAt: number;
  };
  arms: ExperimentArm[];
  srm: {
    checked: boolean;
    threshold: number;
    users: number;
    chiSquare: number | null;
    degreesOfFreedom: number;
    pValue: number | null;
    mismatch: boolean;
    variants: { variant: string; users: number; expectedUsers: number; expectedShare: number; observedShare: number }[];
    unexpected: { variant: string; users: number }[];
  };
  guardrails: GuardrailResult[];
  verdict: {
    state: VerdictState;
    reasons: VerdictReason[];
    winner: string | null;
    variants: Record<string, "better" | "worse" | "inconclusive">;
  };
}
