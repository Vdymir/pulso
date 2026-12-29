import type { PropertyFilter } from "./metrics.ts";

/** Two releases side by side (protocol/release-comparison.md). */
export type ReleaseField = "appVersion" | "buildNumber" | "updateId" | "releaseId" | "deploymentId";
export type SegmentField = "environment" | "channel" | "runtimeVersion";
export type Sides<T> = { baseline: T; candidate: T };

export interface ReleaseOption {
  value: string;
  users: number;
  firstSeen: number;
  lastSeen: number;
}
export interface ComparisonOptions {
  platforms: ({ platform: string } & Record<ReleaseField | SegmentField, ReleaseOption[]>)[];
  /** Less common ones that are left out. */
  omittedPlatforms?: number;
}

export type EventStep = string | { event: string; where: PropertyFilter[] };
export interface ComparisonRequest {
  platform: string;
  baseline: Partial<Record<ReleaseField, string>>;
  candidate: Partial<Record<ReleaseField, string>>;
  window: { mode: "concurrent"; days: number } | ({ mode: "historical" } & Sides<{ from: string; to: string }>);
  segment: Partial<Record<SegmentField, string>> & { users: "all" | "new" | "returning" };
  followUpHours: number;
  conversion?: EventStep;
  activation?: EventStep;
  funnel?: { steps: EventStep[]; windowHours: number };
}

export type ComparisonResult = "worse" | "better" | "no_clear_difference" | "insufficient";
export type ComparisonReason = "no_overlap" | "no_data" | "few_users" | "follow_up" | "different_sources" | "wide_tail";
export interface Estimate {
  value: number;
  /** Null when the measurements do not reach that end. */
  low: number | null;
  high: number | null;
}
export interface Compared {
  baseline: Estimate | null;
  candidate: Estimate | null;
  difference: { value: number; low: number; high: number } | null;
  change: number | null;
  result: ComparisonResult;
  reason: ComparisonReason | null;
}
/** A share of users: how many of them, and out of how many. */
export type ComparedShare = Compared & { users: Sides<number>; count: Sides<number> };
export type ComparedEvent = ComparedShare & { event: string; filtered: boolean; waiting: Sides<number> };
export interface ComparedLatency {
  users: Sides<number>;
  samples: Sides<number>;
  p50: Compared;
  p95: Compared;
}

export interface ComparisonSide {
  selector: Partial<Record<ReleaseField, string>>;
  window: { from: number; to: number } | null;
  firstSeen: number | null;
  lastSeen: number | null;
  users: number;
  newUsers: number;
  sessions: number;
  observedShare: number | null;
  updates: number;
  /** What its rollout offers now. It is who may get it, not who has it. */
  offered: { percentage: number; status: string | null } | null;
}

export interface ReleaseComparison {
  platform: string;
  mode: "concurrent" | "historical";
  followUpHours: number;
  thresholds: { minUsers: number; minMeasuredUsers: number; minChange: number };
  sides: Sides<ComparisonSide>;
  coverage: { total: number; compared: number; unknown: number; withoutUser: number; sharedUsers: number };
  /** A newer server may send notes this dashboard does not know. */
  notes: string[];
  /** Null when both releases were never seen at the same time. */
  metrics: {
    crashes: ComparedShare & {
      sessions: Sides<{ total: number; crashed: number; mixed: number; rate: number | null }>;
      detached: Sides<{ reports: number; users: number }>;
      unplaced: number;
    };
    errors: ComparedShare & { reports: Sides<number> };
    outside: Sides<number>;
    startup: ComparedLatency & { source: string | null; leftOut: number; sampled: boolean };
    screens: { rows: (ComparedLatency & { screen: string })[]; omitted: number; sampled: boolean };
    http: {
      rows: (ComparedLatency & { method: string; host: string; path: string; failureRate: Sides<number | null> })[];
      omitted: number;
      sampled: boolean;
    };
    purchases: ComparedShare & { waiting: Sides<number>; unattributed: number; withoutUser: number };
    conversion: ComparedEvent | null;
    activation: ComparedEvent | null;
    funnel: {
      windowHours: number;
      users: Sides<number>;
      steps: { event: string; filtered: boolean; count: Sides<number>; comparison: Compared | null }[];
    } | null;
  } | null;
}
