import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import type { Config } from "./config.ts";
import { type DB, tx } from "./db.ts";
import { alertRoutes } from "./routes/alerts.ts";
import { analyticsRoutes } from "./routes/analytics.ts";
import { appRoutes } from "./routes/apps.ts";
import { authRoutes } from "./routes/auth.ts";
import { backendCredentialRoutes } from "./routes/backend-credentials.ts";
import { backendLogRoutes } from "./routes/backend-logs.ts";
import { backendTraceRoutes } from "./routes/backend-traces.ts";
import { cohortRoutes } from "./routes/cohorts.ts";
import { debugFileRoutes } from "./routes/debug-files.ts";
import { experimentRoutes } from "./routes/experiments.ts";
import { feedbackRoutes } from "./routes/feedback.ts";
import { flagRoutes } from "./routes/flags.ts";
import { incidentImpactRoutes } from "./routes/incident-impact.ts";
import { issueDiagnosticRoutes } from "./routes/issue-diagnostic.ts";
import { issueFixRoutes } from "./routes/issue-fix.ts";
import { issueVerificationRoutes } from "./routes/issue-verification.ts";
import { memberRoutes } from "./routes/members.ts";
import { monitorRoutes } from "./routes/monitors.ts";
import { otlpRoutes } from "./routes/otlp.ts";
import { otaPolicyRoutes } from "./routes/ota-policies.ts";
import { otaRoutes } from "./routes/ota.ts";
import { probeRoutes } from "./routes/probes.ts";
import { registryRoutes } from "./routes/registry.ts";
import { releaseComparisonRoutes } from "./routes/release-comparison.ts";
import { releaseRecommendationRoutes } from "./routes/release-recommendation.ts";
import { reportRoutes } from "./routes/reports.ts";
import { sdkRoutes } from "./routes/sdk.ts";
import { serviceIncidentRoutes } from "./routes/service-incidents.ts";
import { surveyRoutes } from "./routes/surveys.ts";
import { systemRoutes } from "./routes/system.ts";
import { userRoutes } from "./routes/users.ts";
import { createRouter } from "./routes/router.ts";
import { createServices } from "./services.ts";
import { DAY } from "./util.ts";

export type { Config } from "./config.ts";

const routeGroups = [
  sdkRoutes,
  authRoutes,
  memberRoutes,
  appRoutes,
  debugFileRoutes,
  analyticsRoutes,
  issueDiagnosticRoutes,
  issueFixRoutes,
  issueVerificationRoutes,
  userRoutes,
  feedbackRoutes,
  flagRoutes,
  reportRoutes,
  alertRoutes,
  cohortRoutes,
  experimentRoutes,
  surveyRoutes,
  systemRoutes,
  otaRoutes,
  otaPolicyRoutes,
  registryRoutes,
  releaseComparisonRoutes,
  releaseRecommendationRoutes,
  monitorRoutes,
  serviceIncidentRoutes,
  incidentImpactRoutes,
  probeRoutes,
  otlpRoutes,
  backendTraceRoutes,
  backendLogRoutes,
  backendCredentialRoutes,
];
/** Runs a sweep that pauses, and lets the server answer others at each pause. */
const inTurns = (sweep: () => Generator<void, number>) =>
  Effect.gen(function* () {
    const steps = sweep();
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      yield* Effect.yieldNow;
    }
  });

export const createApp = (db: DB, config: Config) => {
  const services = createServices(db, config);
  const router = createRouter(services);
  for (const register of routeGroups) register(router, services);

  /** Route layer, to be served with HttpRouter.serve. */
  const layer = HttpRouter.addAll(router.routes);
  const web = HttpRouter.toWebHandler(layer.pipe(Layer.provide(HttpServer.layerServices)), { disableLogger: true });
  /** Fetch-style entry point. Relative URLs resolve against http://localhost. */
  const request = (input: string | URL | Request, init?: RequestInit) =>
    web.handler(input instanceof Request ? input : new Request(new URL(String(input), "http://localhost").href, init));
  const { privacy, audit, alerts, digests, releaseAlerts, otaAutomation, monitorRunner, monitorHistory, now } = services;
  const { serviceAlerts, serviceIncidents, probes, probeAlerts, background, backendTraces, backendLogs } = services;
  const { routes, answer } = router;
  return {
    layer,
    routes,
    fetch: web.handler,
    request,
    answer,
    dispose: web.dispose,
    privacy,
    audit,
    alerts,
    digests,
    releaseAlerts,
    otaAutomation,
    monitorRunner,
    serviceAlerts,
    probeAlerts,
    background,
    /** Delete the spans and the logs of the backends that are older than this server keeps. */
    pruneBackendTraces: inTurns(backendTraces.sweep),
    pruneBackendLogs: inTurns(backendLogs.sweep),
    /** Deletes the history and the incidents of the monitors, and the reports of the probes, that are older than this server keeps. */
    pruneMonitors: Effect.suspend(() => monitorHistory.prune(now())).pipe(
      Effect.map(
        (deleted) => deleted + tx(db, () => serviceIncidents.prune(now()) + probes.prune(now() - monitorHistory.days * DAY)),
      ),
    ),
  };
};
