import { createAccess } from "./access.ts";
import { createAlerts } from "./alerts.ts";
import { createAudit } from "./audit.ts";
import { createCohorts } from "./cohorts.ts";
import type { Config } from "./config.ts";
import { createBackendCredentials } from "./backend-credentials.ts";
import { createBackendLinks } from "./backend-links.ts";
import { createBackendLimits, DEFAULT_BACKEND, DEFAULT_LOGS, ratesOf, shares } from "./backend-limits.ts";
import { createBackendLogLinks } from "./backend-log-links.ts";
import { createBackendLogReport } from "./backend-log-report.ts";
import { createBackendLogs } from "./backend-logs.ts";
import { createBackendTraceReport } from "./backend-trace-report.ts";
import { createBackendTraces } from "./backend-traces.ts";
import { createBackground } from "./background.ts";
import { type DB, parse, tx } from "./db.ts";
import { createDigests } from "./digests.ts";
import { createDistributedTraces } from "./distributed-trace.ts";
import { createExperiments } from "./experiments.ts";
import { createExplore } from "./explore.ts";
import type { FlagDef } from "./flags.ts";
import { sdkHealth } from "./health.ts";
import { createIncidentImpact } from "./incident-impact.ts";
import { createIngestLimits } from "./ingest-limits.ts";
import { createIngest } from "./ingest.ts";
import { createIssueDiagnostics } from "./issue-diagnostic.ts";
import { createIssueFixes } from "./issue-fix.ts";
import { createIssueVerification } from "./issue-verification.ts";
import { createIssueOccurrences } from "./issue-occurrences.ts";
import { createLtv } from "./ltv.ts";
import { createMetrics, type Row } from "./metrics.ts";
import { createSymbolicator } from "./native.ts";
import { createMaintenance } from "./maintenance.ts";
import { createModuleActivity } from "./modules.ts";
import { createDestinations } from "./monitor-address.ts";
import { createTransport, hasNetwork, systemResolver } from "./monitor-http.ts";
import { createMonitorHistory } from "./monitor-history.ts";
import { HISTORY_LIMITS } from "./monitor-history-schemas.ts";
import { createMonitorRunner } from "./monitor-runner.ts";
import { createMonitors } from "./monitors.ts";
import { inspectCertificate } from "./monitor-tls.ts";
import { createOtaAutomation } from "./ota-automation.ts";
import { createPolicies } from "./ota-policies.ts";
import { createOta } from "./ota.ts";
import { createPerformanceReleases } from "./performance-releases.ts";
import { createPrivacy } from "./privacy.ts";
import { createProbeAlerts } from "./probe-alerts.ts";
import { createProbes } from "./probes.ts";
import { createRegistry } from "./registry.ts";
import { createReleaseAlerts } from "./release-alerts.ts";
import { createReleaseComparison } from "./release-comparison.ts";
import { createReleaseHealth } from "./release-health.ts";
import { createReleaseReader } from "./release-reader.ts";
import { createReleaseRecommendations } from "./release-recommendation.ts";
import { createReports } from "./reports.ts";
import { createRevenueCat } from "./revenuecat.ts";
import { createServiceAlerts } from "./service-alerts.ts";
import { createServiceIncidentReport } from "./service-incident-report.ts";
import { createServiceIncidents } from "./service-incidents.ts";
import { createServiceTelemetry } from "./service-telemetry.ts";
import { createSurveys } from "./surveys.ts";
import { createSystem } from "./system.ts";
import { createTrackingPlan } from "./tracking-plan.ts";
import { nowMillis } from "./util.ts";

export type AppRow = {
  id: string;
  name: string;
  public_key: string;
  rc_webhook_auth: string;
  rc_signing_secret: string | null;
  created_at: number;
  /** See modules.ts. */
  modules: string | null;
};

/** Everything the routes work with, built once per server over the same database. */
export const createServices = (db: DB, config: Config) => {
  const health = sdkHealth(db);
  const privacy = createPrivacy(db, config.now);
  const now = config.now ?? nowMillis;
  const audit = createAudit(db, now);
  const alerts = createAlerts(db, {
    destinations: config.alertDestinations ?? [],
    publicUrl: config.publicUrl,
    audit,
    now,
    ...(config.alertFetch ? { fetch: config.alertFetch } : {}),
    ...(config.readOnly ? { readOnly: true } : {}),
  });
  const ingest = createIngest(db, { scrubberFor: privacy.scrubberFor, onIssue: alerts.onIssue });
  const limits = createIngestLimits(db, { serverDefault: config.ingestLimit ?? null, now });
  const metrics = createMetrics(db);
  const digests = createDigests(db, { alerts, metrics, now });
  const explore = createExplore(db);
  const symbols = createSymbolicator(db, {
    toolchain: config.toolchain ?? { retrace: null, symbolizer: null, swiftDemangle: null },
    ...(config.symbolCacheDir ? { cacheDir: config.symbolCacheDir } : {}),
    now,
  });
  const backendConfig = config.backend ?? DEFAULT_BACKEND;
  const backendLinks = createBackendLinks(db);
  const issueDiagnostics = createIssueDiagnostics(db, { privacy, symbols, links: backendLinks, now });
  const issueOccurrences = createIssueOccurrences(db, { privacy, now });
  const issueFixes = createIssueFixes(db, now);
  const releaseHealth = createReleaseHealth(db);
  const releaseComparison = createReleaseComparison(db, now);
  const releaseRecommendations = createReleaseRecommendations(db, { comparison: releaseComparison, otaDir: config.otaDir, now });
  const issueVerification = createIssueVerification(db, {
    fixes: issueFixes,
    privacy,
    recommendations: releaseRecommendations,
    now,
  });
  const reader = createReleaseReader(releaseRecommendations, config);
  const releaseAlerts = createReleaseAlerts(db, { alerts, recommendations: releaseRecommendations, reader, config, now });
  const otaPolicies = createPolicies(db, { recommendations: releaseRecommendations, now });
  const otaAutomation = createOtaAutomation(db, {
    policies: otaPolicies,
    recommendations: releaseRecommendations,
    reader,
    releaseAlerts,
    audit,
    now,
  });
  const moduleActivity = createModuleActivity(db);
  const performanceReleases = createPerformanceReleases(db);
  const cohorts = createCohorts(db, now);
  const ltv = createLtv(db, now);
  const rc = createRevenueCat(db);
  const reports = createReports(db, { now });
  const experiments = createExperiments(db, {
    now,
    flag: (appId, key) => loadFlags(appId).find((f) => f.key === key) ?? null,
  });
  const surveys = createSurveys(db, { now });
  const trackingPlan = createTrackingPlan(db, { now });
  const access = createAccess(db, config.adminToken, now);
  const system = createSystem(db, now);
  const ota = createOta(db, { dir: config.otaDir, publicUrl: config.publicUrl, now });
  const registry = createRegistry(db, now);

  const destinations = createDestinations(config.monitors?.allow);
  // A query worker has the same services, and must never send a request.
  const monitoring = !config.readOnly && (config.monitors?.enabled ?? true);
  const monitorHistory = createMonitorHistory(db, config.monitorHistoryDays ?? HISTORY_LIMITS.days);
  const maintenance = createMaintenance(db, now);
  const serviceIncidents = createServiceIncidents(db, { maintenance, days: monitorHistory.days });
  if (!config.readOnly)
    tx(db, () => {
      monitorHistory.adopt(now());
      serviceIncidents.adopt(now());
    });
  const monitors = createMonitors(db, {
    destinations,
    enabled: monitoring,
    now,
    history: monitorHistory,
    incidents: serviceIncidents,
    maintenance,
  });
  const serviceIncidentReport = createServiceIncidentReport(db, {
    incidents: serviceIncidents,
    maintenance,
    enabled: monitoring,
    now,
  });
  const serviceTelemetry = createServiceTelemetry(db, now);
  const incidentImpact = createIncidentImpact(db, {
    telemetry: serviceTelemetry,
    links: backendLinks,
    backendDays: backendConfig.days,
    now,
  });
  const serviceAlerts = createServiceAlerts(db, {
    alerts,
    incidents: serviceIncidents,
    maintenance,
    enabled: monitoring,
    publicUrl: config.publicUrl,
    now,
  });
  const probes = createProbes(db, now);
  const probeAlerts = createProbeAlerts(db, { probes, alerts, audit, publicUrl: config.publicUrl, now });
  const backendCredentials = createBackendCredentials(db, now);
  const backendLimits = createBackendLimits(ratesOf(backendConfig), now);
  const hiddenKeys = (appId: string) => privacy.settings(appId).scrubKeys;
  const backendTraces = createBackendTraces(db, {
    config: backendConfig,
    credentials: backendCredentials,
    limits: backendLimits,
    hiddenKeys,
    now,
  });
  const logConfig = config.backendLogs ?? DEFAULT_LOGS;
  const backendLogLimits = createBackendLimits(shares(logConfig.logsPerMinute), now);
  const backendLogs = createBackendLogs(db, {
    config: logConfig,
    credentials: backendCredentials,
    limits: backendLogLimits,
    hiddenKeys,
    now,
  });
  const backendLogReport = createBackendLogReport(db, { days: logConfig.days, now });
  const backendLogLinks = createBackendLogLinks(db, now);
  const backendTraceReport = createBackendTraceReport(db, { days: backendConfig.days, now });
  const distributedTraces = createDistributedTraces(db, { links: backendLinks, days: backendConfig.days, now });
  const background = createBackground(config.elapsed);
  const monitorRunner = createMonitorRunner(db, {
    monitors,
    destinations,
    resolve: systemResolver,
    transport: createTransport(),
    inspect: inspectCertificate,
    hasNetwork,
    now,
    onLook: () => background.beat("monitors"),
    ...config.monitors?.inject,
  });

  const appByKey = db.prepare("SELECT * FROM apps WHERE public_key = ?");
  const appById = db.prepare("SELECT * FROM apps WHERE id = ?");
  const flagRows = db.prepare("SELECT * FROM flags WHERE app_id = ? ORDER BY key");

  const loadFlags = (appId: string): FlagDef[] =>
    (flagRows.all(appId) as Row[]).map((f) => ({
      key: f.key,
      type: f.type,
      defaultValue: parse(f.default_value) as FlagDef["defaultValue"],
      enabled: f.enabled === 1,
      description: f.description ?? undefined,
      rules: parse(f.rules) ?? [],
      rollout: parse(f.rollout),
    }));

  return {
    db,
    config,
    health,
    privacy,
    now,
    audit,
    alerts,
    ingest,
    limits,
    metrics,
    digests,
    explore,
    symbols,
    issueDiagnostics,
    issueOccurrences,
    issueFixes,
    issueVerification,
    releaseHealth,
    releaseComparison,
    releaseRecommendations,
    releaseAlerts,
    moduleActivity,
    performanceReleases,
    cohorts,
    ltv,
    rc,
    reports,
    experiments,
    surveys,
    trackingPlan,
    access,
    system,
    ota,
    otaPolicies,
    otaAutomation,
    registry,
    monitors,
    monitorHistory,
    monitorRunner,
    maintenance,
    serviceIncidents,
    serviceIncidentReport,
    serviceTelemetry,
    incidentImpact,
    serviceAlerts,
    probes,
    probeAlerts,
    backendConfig,
    backendCredentials,
    backendLimits,
    backendTraces,
    backendTraceReport,
    backendLinks,
    logConfig,
    backendLogLimits,
    backendLogs,
    backendLogReport,
    backendLogLinks,
    distributedTraces,
    background,
    appByKey,
    appById,
    loadFlags,
  };
};

export type Services = ReturnType<typeof createServices>;
