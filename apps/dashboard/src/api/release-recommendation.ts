import type {
  ComparisonReason,
  ComparisonSide,
  Estimate,
  EventStep,
  ReleaseField,
  SegmentField,
  Sides,
} from "./release-comparison.ts";

/** What to do with a release (protocol/release-recommendation.md). A newer server may add values to any of these lists. */
export type ReleaseAction = "continue" | "observe" | "investigate" | "pause" | "consider_rollback";
export type RecommendationMetric =
  "crashes" | "errors" | "startup" | "screens" | "http" | "conversion" | "activation" | "purchases";
export type MetricVerdict = "harm" | "worse" | "early_sign" | "unclear" | "insufficient" | "safe";
export type MetricLimit = "investigate" | "pause" | "rollback";

export interface RecommendationSettings {
  evaluationDays: number;
  minUsers: number;
  minHours: number;
  minCoverage: number;
  maxSharedUsers: number;
  followUpHours: number;
  conversion?: EventStep;
  activation?: EventStep;
  metrics: Record<RecommendationMetric, { enabled: boolean; margin: number; action: MetricLimit; required: boolean }>;
}

export interface MetricFinding {
  item: string | null;
  percentile: "p50" | "p95" | null;
  users: Sides<number>;
  baseline: Estimate | null;
  candidate: Estimate | null;
  difference: { value: number; low: number; high: number } | null;
  verdict: MetricVerdict;
  reason: ComparisonReason | null;
}
export interface MetricEvidence {
  metric: RecommendationMetric;
  unit: "share" | "ms";
  higherIs: "worse" | "better";
  margin: { value: number; kind: "points" | "relative" };
  required: boolean;
  action: MetricLimit;
  verdict: MetricVerdict;
  findings: MetricFinding[];
}

export interface ExternalIncident {
  id: string;
  title: string;
  startedAt: number;
  /** Null while it goes on. */
  endedAt: number | null;
  /** Null when it reaches every platform. */
  platform: string | null;
}

export interface ReleaseRecommendation {
  action: ReleaseAction;
  reasons: { code: string; metric?: RecommendationMetric; verdict?: MetricVerdict }[];
  /** Why the action is not a stronger one. */
  holds: string[];
  doubts: string[];
  platform: string;
  baseline: Partial<Record<ReleaseField, string>> | null;
  candidate: Partial<Record<ReleaseField, string>>;
  plan: {
    startedAt: number;
    check: number;
    checks: number;
    readUntil: number;
    nextAt: number | null;
    over: boolean;
  };
  update: {
    id: string;
    channel: string;
    runtimeVersion: string;
    message: string | null;
    publishedAt: number;
    rollout: { status: "active" | "paused" | "completed" | "cancelled" | "superseded"; percentage: number } | null;
  } | null;
  evidence: MetricEvidence[];
  sides: Sides<ComparisonSide> | null;
  coverage: { total: number; unknown: number; sharedUsers: number } | null;
  rollback: { updateId: string | null; verified: boolean; checks: { check: string; ok: boolean }[] } | null;
  incidents: Pick<ExternalIncident, "id" | "title" | "startedAt" | "endedAt">[];
}

/** What GET /api/apps/:appId/release-recommendations returns. */
export interface ReleaseRecommendations {
  settings: RecommendationSettings;
  recommendations: ReleaseRecommendation[];
}
export interface RecommendationRequest {
  platform: string;
  baseline: Partial<Record<ReleaseField, string>>;
  candidate: Partial<Record<ReleaseField, string>>;
  since?: string;
  segment: Partial<Record<SegmentField, string>>;
}
