// Apps, usage, revenue, performance, feedback, flags and people (apps/server/src).

/** A part of Pulso that an app can use on its own (modules.ts in apps/server/src). */
export type Module = "errors" | "analytics" | "performance" | "flags" | "feedback" | "revenue";

/** What GET /api/apps/:appId/modules returns. */
export interface ModuleState {
  modules: Module[];
  /** When each module last got data. Flags send none. */
  lastData: Partial<Record<Module, number | null>>;
}

export interface AppInfo {
  id: string;
  name: string;
  publicKey: string;
  createdAt: number;
  /** What the app uses. Missing means everything. */
  modules?: Module[];
  revenueCat: {
    webhookUrl: string;
    /** Null unless the signed-in principal can manage apps. */
    authorizationHeader: string | null;
    signingSecretConfigured: boolean;
  };
}

export interface Portfolio {
  totals: { netRevenue: number | null; mrr: number | null; activeUsers: number | null; activeSubscriptions: number | null };
  apps: {
    id: string;
    name: string;
    /** What the app uses. Missing means everything. */
    modules?: Module[];
    activeUsers: number;
    mau: number;
    sessions: number;
    crashFreeSessions: number | null;
    netRevenue: number;
    mrr: number;
    activeSubscriptions: number;
    arpu: number | null;
    openIssues: number;
    newFeedback: number;
    /** `revenue` is sales and `refunds` is negative: see `netOf`. */
    daily: { day: string; users: number; revenue: number; refunds?: number }[];
  }[];
}

export interface Breakdown {
  value: string;
  sessions: number;
  users: number;
  crash_free: number | null;
}
export interface EventStat {
  name: string;
  count: number;
  users: number;
  last_seen: number;
}

export interface Overview {
  kpis: {
    activeUsers: number;
    dau: number;
    wau: number;
    mau: number;
    newUsers: number;
    sessions: number;
    avgSessionSec: number | null;
    crashFreeSessions: number | null;
    crashFreeUsers: number | null;
    errors: number;
    fatalErrors: number;
    openIssues: number;
    newFeedback: number;
    netRevenue: number | null;
    mrr: number | null;
    activeSubscriptions: number;
    arpu: number | null;
  };
  daily: {
    day: string;
    users: number;
    sessions: number;
    crashed: number;
    newUsers: number;
    errors: number;
    /** Sales. `refunds` is negative: see `netOf`. */
    revenue: number;
    refunds?: number;
  }[];
  topEvents: EventStat[];
  topScreens: EventStat[];
  platforms: Breakdown[];
  versions: Breakdown[];
  /** Missing on servers older than the coverage report. */
  coverage?: {
    sessions: number;
    sessionsWithUser: number;
    users: number;
    identifiedUsers: number;
    events: number;
    eventsWithUser: number;
    revenueEvents: number;
    linkedRevenueEvents: number;
  };
}

export interface EventDetail {
  name: string;
  daily: { day: string; count: number; users: number }[];
  props: string[];
  values: { value: string | number; count: number; users: number }[];
}

export interface FunnelStep {
  name: string;
  users: number;
  conversion: number | null;
  stepConversion: number | null;
  medianSecFromPrev: number | null;
}
export type FilterOp = "eq" | "neq" | "contains" | "gt" | "lt" | "exists" | "not_exists";
export interface PropertyFilter {
  property: string;
  op: FilterOp;
  value?: string;
}
export type FunnelMode = "closed" | "open";
export type FunnelBreakdownBy = "platform" | "app_version";
export interface FunnelBreakdown {
  by: FunnelBreakdownBy;
  segments: { value: string; users: number; steps: FunnelStep[] }[];
  omitted: number;
}
export interface PathNode {
  id: number;
  parent: number | null;
  depth: number;
  type: "event" | "end" | "other";
  name: string | null;
  sessions: number;
  share: number | null;
}
export interface PathResult {
  event: string;
  direction: "forward" | "backward";
  depth: number;
  sessions: number;
  sampled: boolean;
  nodes: PathNode[];
}
export interface RetentionCohort {
  week: string;
  size: number;
  retention: (number | null)[];
}

export interface Performance {
  metrics: { name: string; unit: string; count: number; p50: number | null; p75: number | null; p95: number | null }[];
  http: {
    method: string;
    host: string;
    path: string;
    count: number;
    p50: number | null;
    p95: number | null;
    errorRate: number | null;
  }[];
  trends: Record<string, { day: string; p75: number | null }[]>;
  /** Startup percentiles by `app.start` type (cold, warm or unknown). Missing on servers before tracing. */
  startup?: ({ type: string } & Percentiles)[];
  /** `screen.load` percentiles by screen. Missing on servers before tracing. */
  screens?: ({ screen: string } & Percentiles)[];
}

export interface PerformanceComparison {
  /** The version or update it was compared with. */
  baseline: string | null;
  verdict: "regressed" | "improved" | "stable" | "insufficient" | "incomparable" | "baseline";
  /** Change of the p75: 0.1 is 10 % slower. */
  change: number | null;
}
interface MeasuredRelease extends Omit<Percentiles, "count"> {
  users: number;
  samples: number;
  firstSeen: number;
  lastSeen: number;
  /** What an app start counts from, such as `process` or `sdk_init`. Null for other measurements. */
  source: string | null;
  comparison: PerformanceComparison;
}
/** One time measurement by app version, and by over-the-air update where a version had several. */
export interface PerformanceReleases {
  metric: string;
  thresholds: { minUsers: number; minChange: number };
  sampled: boolean;
  platforms: {
    platform: string;
    samples: number;
    regressions: number;
    releases: (MeasuredRelease & { version: string; updates: (MeasuredRelease & { updateId: string })[] })[];
  }[];
}

export interface Percentiles {
  count: number;
  p50: number | null;
  p75: number | null;
  p95: number | null;
}

export interface TraceSummary {
  traceId: string;
  name: string;
  startedAt: number;
  durationMs: number;
  spans: number;
  errors: number;
  platform: string | null;
  appVersion: string | null;
}

export interface TraceSpan {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  offsetMs: number;
  durationMs: number;
  status: "ok" | "error" | null;
  attrs: Record<string, string | number | boolean>;
  platform: string | null;
  appVersion: string | null;
  sessionId: string | null;
}

export interface TraceDetail {
  traceId: string;
  /** Some backend may have continued it, so distributed-traces/:traceId says more. */
  joined?: boolean;
  startedAt: number;
  durationMs: number;
  spans: TraceSpan[];
}

export interface Revenue {
  kpis: {
    grossRevenue: number | null;
    refunds: number | null;
    netRevenue: number | null;
    proceeds: number | null;
    mrr: number | null;
    arr: number | null;
    activeSubscriptions: number;
    activeTrials: number;
    billingIssues: number;
    cancelledButActive: number;
    atRiskMrr: number | null;
    newPaidSubscriptions: number;
    trialsStarted: number;
    trialConversions: number;
    churned: number;
    payingUsers: number;
    arpu: number | null;
    arppu: number | null;
    payerConversion: number | null;
    payersWithCrashes: number;
  };
  daily: { day: string; revenue: number | null; refunds: number | null }[];
  byProduct: { product: string; revenue: number | null; transactions: number }[];
  byStore: { key: string; revenue: number | null }[];
  byCountry: { key: string; revenue: number | null }[];
  byPlatform: { key: string; revenue: number | null }[];
  coverage?: { revenueEvents: number; linkedRevenueEvents: number };
  recent: {
    id: string;
    type: string;
    app_user_id: string | null;
    user_key: string | null;
    product_id: string | null;
    period_type: string | null;
    store: string | null;
    environment: string | null;
    price_usd: number | null;
    currency: string | null;
    price_local: number | null;
    country: string | null;
    cancel_reason: string | null;
    ts: number;
  }[];
}

/** One day mark of an LTV row: cumulative net revenue of the users who reached it. */
export interface LtvMark {
  day: number;
  users: number;
  complete: boolean;
  netRevenue: number | null;
  revenuePerUser: number | null;
  payingUsers: number;
}

export interface LtvRow {
  key: string;
  users: number;
  payingUsers: number;
  payingConversion: number | null;
  netRevenue: number | null;
  arpu: number | null;
  arppu: number | null;
  marks: LtvMark[];
}

/** What GET /api/apps/:appId/revenue/ltv returns. */
export interface Ltv {
  group: "week" | "month" | "platform";
  from: string;
  to: string;
  cohort: { id: string; name: string } | null;
  marks: number[];
  computedAt: number;
  revenueData: { connected: boolean; productionEvents: number; lastEventAt: number | null; excludedBeforeFirstSeen: number };
  total: LtvRow;
  groups: LtvRow[];
}

export interface FeedbackItem {
  id: string;
  kind: "bug" | "idea" | "other";
  message: string;
  email: string | null;
  has_screenshot: number;
  user_key: string | null;
  session_id: string | null;
  platform: string | null;
  app_version: string | null;
  metadata: Record<string, unknown> | null;
  status: string;
  created_at: number;
}

export type FlagValue = boolean | string | number;
export interface Condition {
  attr: string;
  op: string;
  value: string | number | string[];
}
export interface Flag {
  key: string;
  type: "boolean" | "string" | "number";
  defaultValue: FlagValue;
  enabled: boolean;
  description?: string;
  rules: { conditions: Condition[]; value: FlagValue }[];
  rollout: { percentage: number; value: FlagValue } | null;
}

export interface UserTimeline {
  userKey: string;
  traits: Record<string, unknown>;
  summary: {
    sessions: number;
    first_seen: number | null;
    last_seen: number | null;
    crashes: number | null;
    platforms: string | null;
    versions: string | null;
    ltv: number | null;
  };
  subscriptions: {
    key: string;
    productId: string | null;
    store: string | null;
    status: string;
    periodType: string | null;
    expiresAt: number | null;
    willRenew: boolean;
    billingIssue: boolean;
    lastPrice: number | null;
    periodDays: number | null;
  }[];
  timeline: { ts: number; kind: string; title: string; detail: string | null; session_id: string | null }[];
}
