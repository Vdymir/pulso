import type { OtaPlatform } from "./ota.ts";
import type { RecommendationMetric } from "./release-recommendation.ts";

/** What Pulso may do by itself with the rollouts of a channel (protocol/ota-policies.md). */
export interface OtaPolicy {
  channel: string;
  mode: "manual" | "auto_pause";
  /** Whether the approval counts now. The thresholds may have changed after it. */
  inEffect: boolean;
  revision: number;
  approvedBy: string;
  approvedAt: number;
  revokedBy: string | null;
  revokedAt: number | null;
}

/** What GET /api/apps/:appId/ota/policies returns. A newer server may add values to `automation`. */
export interface OtaPolicies {
  /** Names the thresholds. An approval is for the ones on screen. */
  settingsId: string;
  /** The metrics that can lead to a pause. */
  metrics: RecommendationMetric[];
  policies: OtaPolicy[];
  rollouts: {
    updateId: string;
    channel: string;
    platform: OtaPlatform;
    runtimeVersion: string;
    status: "active" | "paused";
    percentage: number;
    automation: string;
    nextCheckAt: number | null;
  }[];
}

export interface OtaPolicyDecision {
  updateId: string;
  channel: string;
  platform: OtaPlatform;
  runtimeVersion: string;
  outcome: "paused" | "kept";
  recommendation: string;
  reasons: string[];
  facts: Record<string, string | number | null>;
  check: number;
  decidedAt: number;
}
