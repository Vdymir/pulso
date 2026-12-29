/** Incidents of monitored services and their maintenance (protocol/service-incidents.md). */
export interface ServiceIncident {
  id: string;
  state: "down" | "unknown" | "ended";
  monitorId: string | null;
  serviceId: string | null;
  monitor: string;
  service: string;
  environment: string;
  startedAt: number;
  startedExact: boolean;
  detectedAt: number;
  lastOkAt: number | null;
  lastFailureAt: number;
  endedAt: number | null;
  endReason: string | null;
  downMs: number;
  upMs: number;
  unobservedMs: number;
  reopened: number;
  failures: number;
  reasons: Record<string, number>;
  first: { reason: string | null; status: number | null };
  last: { reason: string | null; status: number | null };
  inMaintenance: boolean;
  acknowledged: { at: number; by: string } | null;
}
/** What GET /api/apps/:appId/service-incidents returns, the open ones first. */
export interface ServiceIncidents {
  open: number;
  incidents: ServiceIncident[];
  next: string | null;
}
export interface IncidentEntry {
  id: number;
  at: number;
  kind: string;
  by: string | null;
  text?: string;
  from?: number;
}
export interface MaintenanceWindow {
  id: string;
  state: "planned" | "active" | "ended";
  monitor: { id: string; name: string } | null;
  service: { id: string; name: string; environment: string };
  startsAt: number;
  endsAt: number;
  note: string | null;
  createdBy: string | null;
  revision: number;
}
/** What GET /api/apps/:appId/service-incidents/:id returns. */
export interface ServiceIncidentDetail {
  incident: ServiceIncident;
  timeline: IncidentEntry[];
  maintenance: MaintenanceWindow[];
  notices: { ruleId: string; destination: string; stage: string; at: number; reminders: number; down: string }[];
}
