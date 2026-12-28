// Whether a fix worked (protocol/issue-verification.md).

export type FixState = "not_observed" | "insufficient" | "improved" | "persists" | "verified" | "regressed";
export type FlowKind = "screen" | "event" | "operation";
export interface Range {
  value: number;
  low: number;
  high: number;
}
/** People and their days of use, one for each person and UTC day. */
export interface FixGroup {
  from: number;
  to: number;
  people: number;
  days: number;
  errorDays: number;
  rate: Range | null;
}
export interface FixCode {
  kind: "fix" | "declared" | "before" | "later" | "unknown";
  appVersion: string | null;
  buildNumber: string | null;
  updateId: string | null;
  releaseId: string | null;
  deploymentId: string | null;
  sessions: number;
  errors: number;
  lastError: number | null;
}
export interface PlatformVerdict {
  platform: string;
  state: FixState;
  /** `declared`: only somebody's word links the code to the fix. */
  basis: "commit" | "declared" | null;
  reasons: string[];
  blockers: string[];
  firstSeen: number | null;
  errorsWithFix: number;
  verifiedAt: number | null;
  regressedAt: number | null;
  plan: { check: number; checks: number; readUntil: number; nextAt: number | null; over: boolean } | null;
  exposure: "flow" | "general" | null;
  flow: { kind: FlowKind; name: string; source: "found" | "chosen"; precedes: number | null } | null;
  flowProblem: string | null;
  before: FixGroup | null;
  withFix: FixGroup | null;
  meanwhile: FixGroup | null;
  expected: Range | null;
  neededDays: number | null;
  incidents: { title: string; startedAt: number; endedAt: number | null }[];
  code: FixCode[];
}
export interface FixSuccessor {
  issueId: string;
  type: string;
  message: string;
  culprit: string | null;
  matches: ("type" | "message" | "location")[];
  platforms: string[];
  firstSeen: number;
  errors: number;
  dismissed: boolean;
}
export interface FixReview {
  revision: number;
  flows: { platform: string; kind: FlowKind; name: string }[];
  dismissed: string[];
}
export interface FixVerification {
  issueId: string;
  fixId: string;
  settings: { evaluationDays: number; minUsers: number; minHours: number; minCoverage: number };
  review: FixReview;
  platforms: PlatformVerdict[];
  successors: FixSuccessor[];
  pendingSuccessors: number;
  errorsWithoutPlatform: number;
}
