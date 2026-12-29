import { z } from "zod";
import { backendLogGroupsSchema, backendLogsSchema } from "./backend-log-schemas.ts";
import {
  backendCredentialChangeSchema,
  backendCredentialInputSchema,
  backendCredentialsSchema,
  backendOperationsSchema,
  backendRotationSchema,
  backendTelemetrySchema,
  backendTraceSchema,
  backendTracesSchema,
} from "./backend-trace-schemas.ts";
import { distributedTraceSchema } from "./distributed-trace-schemas.ts";
import { eventSchema, batchSchema, feedbackSchema } from "./ingest.ts";
import { incidentImpactSchema, issueServiceIncidentsSchema } from "./incident-impact-schemas.ts";
import { issueDiagnosticSchema } from "./issue-diagnostic-schemas.ts";
import { issueFixesSchema, issueFixSchema } from "./issue-fix-schemas.ts";
import { issueFixReviewSchema, issueFixVerificationSchema } from "./issue-verification-schemas.ts";
import { issueOccurrencesSchema } from "./issue-occurrences-schemas.ts";
import { monitorHistorySchema } from "./monitor-history-schemas.ts";
import { monitorSchema, monitorStatusSchema, serviceSchema, servicesSchema } from "./monitor-schemas.ts";
import { otaPolicySchema } from "./ota-policy-schemas.ts";
import { otaManifestSchema, otaPublishSchema, otaRolloutSchema } from "./ota-schemas.ts";
import { probeInputSchema, probeReportSchema, probesSchema } from "./probe-schemas.ts";
import { deploymentSchema, releaseSchema } from "./registry-schemas.ts";
import { releaseComparisonSchema } from "./release-comparison-schemas.ts";
import {
  externalIncidentSchema,
  recommendationSettingsSchema,
  releaseRecommendationSchema,
} from "./release-recommendation-schemas.ts";
import {
  maintenanceChangeSchema,
  maintenanceSchema,
  maintenanceWindowSchema,
  serviceIncidentNoteSchema,
  serviceIncidentSchema,
  serviceIncidentsSchema,
} from "./service-incident-schemas.ts";
import { serviceTelemetryInputSchema, serviceTelemetrySchema } from "./service-telemetry-schemas.ts";
import { questionSchema, surveyResponseSchema, surveysRequestSchema } from "./surveys.ts";
import { planCheckSchema, trackingPlanSchema } from "./tracking-plan.ts";

export const sdkSchema = z.object({
  name: z
    .string()
    .regex(/^pulso-[a-z0-9-]+$/)
    .max(64),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+([-+][a-zA-Z0-9.-]+)?$/)
    .max(64),
  language: z.string().min(1).max(32),
  protocol: z.literal(1),
});

export const contracts = {
  event: eventSchema,
  batch: batchSchema.extend({ sdk: sdkSchema.optional(), events: z.array(eventSchema).max(200) }),
  flags: z.object({ context: z.record(z.string(), z.string()).optional(), etag: z.string().optional() }),
  feedback: feedbackSchema,
  surveys: surveysRequestSchema,
  surveyResponse: surveyResponseSchema,
  sdk: sdkSchema,
  /** The protocol/events.json format, and the body of the admin route POST /api/apps/:appId/plan-check. */
  trackingPlan: trackingPlanSchema,
  planCheck: planCheckSchema,
  /** The signed manifest of an Expo OTA update, and the body of the admin route POST /api/apps/:appId/ota/updates. */
  otaManifest: otaManifestSchema,
  otaPublish: otaPublishSchema,
  /** The body of the admin route PUT /api/apps/:appId/ota/updates/:id/rollout. */
  otaRollout: otaRolloutSchema,
  /** The body of the admin route PUT /api/apps/:appId/ota/policies/:channel. */
  otaPolicy: otaPolicySchema,
  /** The bodies of the admin routes POST /api/apps/:appId/releases and POST /api/apps/:appId/deployments. */
  release: releaseSchema,
  deployment: deploymentSchema,
  /** The body of the admin route POST /api/apps/:appId/release-comparison. */
  releaseComparison: releaseComparisonSchema,
  /** The bodies of the admin routes under /api/apps/:appId/release-recommendations and /api/apps/:appId/external-incidents. */
  releaseRecommendation: releaseRecommendationSchema,
  recommendationSettings: recommendationSettingsSchema,
  externalIncident: externalIncidentSchema,
  /** What the admin route GET /api/apps/:appId/issues/:issueId/diagnostic answers, to be read outside Pulso. */
  issueDiagnostic: issueDiagnosticSchema,
  /** What the admin route GET /api/apps/:appId/issues/:issueId/occurrences answers. */
  issueOccurrences: issueOccurrencesSchema,
  /** The body of the admin route PATCH /api/apps/:appId/issues/:issueId/fixes/:fixId, and what GET …/fixes answers. */
  issueFix: issueFixSchema,
  issueFixes: issueFixesSchema,
  /** The body of the admin route PATCH …/fixes/:fixId/verification, and what GET answers there. */
  issueFixReview: issueFixReviewSchema,
  issueFixVerification: issueFixVerificationSchema,
  /** The bodies of the admin routes under /api/apps/:appId/services and /api/apps/:appId/monitors. */
  service: serviceSchema,
  monitor: monitorSchema,
  /** What the admin routes GET /api/apps/:appId/services and GET /api/apps/:appId/monitors/:id answer. */
  services: servicesSchema,
  monitorStatus: monitorStatusSchema,
  /** What the admin route GET /api/apps/:appId/monitors/:id/history answers. */
  monitorHistory: monitorHistorySchema,
  /** What the admin routes GET /api/apps/:appId/service-incidents and GET …/service-incidents/:id answer. */
  serviceIncidents: serviceIncidentsSchema,
  serviceIncident: serviceIncidentSchema,
  /** The body of the admin route POST …/service-incidents/:id/notes. */
  serviceIncidentNote: serviceIncidentNoteSchema,
  /** The bodies of the admin routes POST and PUT under /api/apps/:appId/maintenance, and what GET answers there. */
  maintenanceWindow: maintenanceWindowSchema,
  maintenanceChange: maintenanceChangeSchema,
  maintenance: maintenanceSchema,
  /** The body of the admin route PUT /api/apps/:appId/services/:id/telemetry, and what it and GET answer. */
  serviceTelemetryChange: serviceTelemetryInputSchema,
  serviceTelemetry: serviceTelemetrySchema,
  /** What the admin routes GET …/service-incidents/:id/impact and GET …/issues/:issueId/service-incidents answer. */
  incidentImpact: incidentImpactSchema,
  issueServiceIncidents: issueServiceIncidentsSchema,
  /** The body of POST /v1/probe/report, which only external probes send. */
  probeReport: probeReportSchema,
  /** The body of the admin routes POST /api/probes and PUT /api/probes/:id, and what GET /api/probes answers. */
  probe: probeInputSchema,
  probes: probesSchema,
  /** The bodies of the admin routes under /api/apps/:appId/backend-credentials, and what GET answers there. */
  backendCredential: backendCredentialInputSchema,
  backendCredentialChange: backendCredentialChangeSchema,
  backendRotation: backendRotationSchema,
  backendCredentials: backendCredentialsSchema,
  /** What the admin routes GET …/backend-telemetry, …/backend-traces, …/backend-traces/:traceId and …/backend-operations answer. */
  backendTelemetry: backendTelemetrySchema,
  backendTraces: backendTracesSchema,
  backendTrace: backendTraceSchema,
  backendOperations: backendOperationsSchema,
  /** What the admin routes GET …/backend-logs and …/backend-log-groups answer. */
  backendLogs: backendLogsSchema,
  backendLogGroups: backendLogGroupsSchema,
  /** What the admin route GET …/distributed-traces/:traceId answers. */
  distributedTrace: distributedTraceSchema,
};

export const schemas = Object.fromEntries(
  Object.entries(contracts).map(([name, schema]) => [name, z.toJSONSchema(schema, { io: "input", target: "draft-2020-12" })]),
);

/** Response bodies described from validators, for the OpenAPI document. Servers always fill in defaults. */
export const responseSchemas = {
  surveys: z.toJSONSchema(
    z.object({
      surveys: z.array(
        z.object({ id: z.string(), name: z.string(), questions: z.array(questionSchema), trigger: z.string().nullable() }),
      ),
    }),
    { io: "output", target: "draft-2020-12" },
  ),
};
