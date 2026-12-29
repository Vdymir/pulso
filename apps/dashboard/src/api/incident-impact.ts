/**
 * What happened in the apps during an incident of a service (protocol/incident-impact.md). A newer server may add values to
 * any of these lists.
 */
export interface TelemetryRequest {
  host: string | null;
  path: string | null;
}
export interface TelemetryFlow {
  from: { kind: "track" | "screen"; name: string };
  to: { kind: "track" | "screen"; name: string };
  withinMinutes: number;
}
/** What GET /api/apps/:appId/services/:id/telemetry returns. */
export interface ServiceTelemetry {
  service: { id: string; name: string; environment: string };
  requests: TelemetryRequest[];
  flows: TelemetryFlow[];
  revision: number;
  updatedAt: number | null;
  used: { source: string; requests: TelemetryRequest[] };
  sharedWith: string[];
  seen: { host: string | null; requests: number }[];
}

export interface ImpactShare {
  people: number;
  affected: number;
  share: number;
  low: number;
  high: number;
}
interface Compared {
  outage: ImpactShare | null;
  usual: (ImpactShare & { days: number; lowestDay: number; highestDay: number }) | null;
  difference: { value: number; low: number; high: number } | null;
  result: string;
  reason: string | null;
}
export interface ImpactMeasure extends Compared {
  measure: string;
  flow: TelemetryFlow | null;
  worseWhen: "higher" | "lower";
  ruledOut: boolean;
  before: string;
  after: string;
}
export interface ImpactSegment extends Compared {
  platform: string;
  version: string | null;
}
type Span = { from: number; to: number };
type Percentiles = { requests: number; p50: number | null; p95: number | null };
export interface RelatedIncident {
  id: string;
  service: string;
  monitor: string;
  startedAt: number;
  endedAt: number | null;
}
/** What GET /api/apps/:appId/service-incidents/:id/impact returns. */
export interface IncidentImpact {
  incident: RelatedIncident & { environment: string };
  computedAt: number;
  settlesAt: number;
  window: { outage: Span[]; before: Span | null; after: Span | null };
  days: (Span & { used: boolean; reason: string | null })[];
  join: { source: string; requests: TelemetryRequest[]; sharedWith: string[] };
  evidence: { level: string; supports: string[]; against: { code: string; blocks: boolean }[]; limits: string[] };
  activity: { state: string; people: number; usual: { low: number; median: number; high: number } | null };
  measures: ImpactMeasure[];
  latency: { outage: Percentiles; usual: Percentiles } | null;
  issues: { id: string; type: string; message: string; isNew: boolean; people: number; share: number; usualShare: number }[];
  segments: { measure: string; rows: ImpactSegment[]; omitted: number };
  /** The failed requests to the service, by what the backends sent about them. */
  reach: {
    failed: number;
    reached: number;
    notReceived: number;
    noContext: number;
    unknown: number;
    notChecked: number;
  } | null;
  traces: { traceId: string; at: number }[];
  releases: { kind: string; name: string; platform: string | null; at: number | null }[];
  externalIncidents: { id: string; title: string }[];
  otherIncidents: RelatedIncident[];
  purchases: { buyers: number; usual: { low: number; median: number; high: number } } | null;
}
/** What GET /api/apps/:appId/issues/:issueId/service-incidents returns. */
export interface IssueServiceIncidents {
  days: number;
  occurrences: number;
  incidents: (RelatedIncident & { environment: string; occurrences: number })[];
  timeShare: number;
}
