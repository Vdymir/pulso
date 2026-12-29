import type { LogRejection } from "../backend-log-schemas.ts";
import { LOG_LIMITS } from "../backend-log-levels.ts";
import { BACKEND_LIMITS as LIMITS, type Rejection } from "../backend-trace-schemas.ts";
import type { Sender } from "../backend-credentials.ts";
import { type LogsRequest, readLogsRequest } from "../otlp-logs.ts";
import { readTraceRequest } from "../otlp-traces.ts";
import type { Services } from "../services.ts";
import { receiveOtlp } from "./otlp-receive.ts";
import type { Router } from "./router.ts";

const HASH_CHUNK = 1_048_576;
/** Reads the logs, and hashes the bytes of their request, which is what tells one that is sent again. */
const readLogs = function* (body: Uint8Array): Generator<void, LogsRequest & { readonly hash: Uint8Array }> {
  const hasher = new Bun.CryptoHasher("sha256");
  for (let from = 0; from < body.byteLength; from += HASH_CHUNK) {
    hasher.update(body.subarray(from, from + HASH_CHUNK));
    yield;
  }
  return { ...(yield* readLogsRequest(body)), hash: hasher.digest().subarray(0, 16) };
};

const whose = (sender: Sender) => ({
  no_service: "it has no service.name, so set OTEL_SERVICE_NAME",
  invalid_service: "its service.name is not valid",
  other_service: `its service.name is not the one of the credential (${sender.service})`,
  other_environment: `its deployment.environment.name is not the one of the credential (${sender.environment})`,
});

/** OTLP/HTTP for backends: traces (protocol/backend-traces.md) and logs (protocol/backend-logs.md). */
export const otlpRoutes = (router: Router, services: Services) => {
  const { backendConfig, backendCredentials: credentials, backendLimits, backendTraces } = services;
  const { logConfig, backendLogLimits, backendLogs } = services;
  receiveOtlp(router, {
    credentials,
    receiver: {
      signal: "traces",
      path: "/v1/traces",
      records: "spans",
      message: "ExportTraceServiceRequest",
      enabled: backendConfig.enabled,
      variable: "PULSO_TRACES",
      tooMany: "Too many spans. Sample them, or raise PULSO_TRACE_SPANS_PER_MINUTE",
      limits: backendLimits,
      read: readTraceRequest,
      count: (request) => request.spans,
      store: backendTraces.store,
      refuse: backendTraces.refuse,
      why: (sender): Record<Rejection, string> => ({
        ...whose(sender),
        invalid_id: "its trace, span or parent ID is not valid",
        invalid_time: "it has no start, ends before it starts or lasts more than 30 days",
        too_old: "it started before the days that the server keeps",
        in_future: "it starts more than an hour from now, so check the clock",
        too_many_services: `the app already has ${LIMITS.sourcesPerApp} services with spans`,
        too_many_spans: "the request had too many spans, so send smaller batches",
        storage_full: "the space for traces is full",
      }),
    },
  });
  receiveOtlp(router, {
    credentials,
    receiver: {
      signal: "logs",
      path: "/v1/logs",
      records: "logs",
      message: "ExportLogsServiceRequest",
      enabled: logConfig.enabled,
      variable: "PULSO_LOGS",
      tooMany: "Too many logs. Send only the levels that you need, or raise PULSO_LOG_RECORDS_PER_MINUTE",
      limits: backendLogLimits,
      read: readLogs,
      count: (request) => request.logs,
      store: (sender, request) => backendLogs.store(sender, request, request.hash),
      refuse: backendLogs.refuse,
      why: (sender): Record<LogRejection, string> => ({
        ...whose(sender),
        too_old: "it is from before the days that the server keeps",
        too_many_services: `the app already has ${LOG_LIMITS.sourcesPerApp} services with logs`,
        too_many_logs: "the request had too many logs, so send smaller batches",
        storage_full: "the space for logs is full",
      }),
    },
  });
};
