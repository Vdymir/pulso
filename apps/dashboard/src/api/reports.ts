// Saved reports (apps/server/src/reports.ts).

export type ReportMetric = "active_users" | "sessions" | "crash_free_sessions" | "events" | "errors" | "crashes";
export type ReportRange = { type: "relative"; days: number } | { type: "absolute"; from: string; to: string };
export interface ReportFilters {
  platforms: string[];
  appVersions: string[];
}
export type ReportWidget = { id: string; title?: string } & (
  | { type: "kpi" | "trend"; metric: ReportMetric; event?: string }
  | { type: "top_events"; kind: "track" | "screen"; limit: number }
  | {
      type: "breakdown";
      dimension: "platform" | "app_version";
      metric: "sessions" | "active_users" | "crash_free_sessions";
      limit: number;
    }
  | { type: "top_issues"; fatalOnly: boolean; limit: number }
);
export interface ReportDefinition {
  range: ReportRange;
  filters: ReportFilters;
  widgets: ReportWidget[];
}
/** What POST /api/apps/:appId/reports takes. PUT also takes the `revision` being edited. */
export interface ReportInput {
  name: string;
  description: string;
  visibility: "private" | "shared";
  definition: ReportDefinition;
}
export interface Report extends ReportInput {
  id: string;
  owner: { id: string; name: string | null };
  mine: boolean;
  canEdit: boolean;
  canDelete: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
}
export type WidgetResult =
  | { id: string; type: "kpi"; value: number | null; previous: number | null }
  | { id: string; type: "trend"; points: { day: string; value: number | null }[] }
  | { id: string; type: "top_events"; rows: { name: string; count: number; users: number }[] }
  | { id: string; type: "breakdown"; rows: { value: string; metric: number | null }[] }
  | {
      id: string;
      type: "top_issues";
      rows: { id: string; type: string; message: string; count: number; fatal: number; users: number }[];
    }
  | { id: string; type: ReportWidget["type"]; skipped: true };
/** What running a report (GET …/reports/:id/data or POST …/reports/preview) returns. */
export interface ReportRun {
  range: { from: number; to: number; days: number };
  widgets: WidgetResult[];
  truncated: boolean;
}
export interface ReportSuggestions {
  platforms: string[];
  appVersions: string[];
  events: string[];
}
