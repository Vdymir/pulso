import { gunzip } from "node:zlib";
import { Data, Effect, Random, Semaphore } from "effect";
import { HttpServerResponse } from "effect/http";
import type { Sender } from "../backend-credentials.ts";
import { BACKEND_LIMITS as LIMITS, type Refusal, type Rejection } from "../backend-trace-schemas.ts";
import type { Stored } from "../backend-traces.ts";
import { Malformed, readTraceRequest } from "../otlp-traces.ts";
import { encodeExportResponse, encodeStatus } from "../otlp-wire.ts";
import type { Services } from "../services.ts";
import type { Ctx, Response } from "./http.ts";
import type { Router } from "./router.ts";

const PROTOBUF = "application/x-protobuf";
const MIB = 1_048_576;
/** What a request counts for each of these bytes, because reading many bytes costs even when there are few spans. */
const BYTES_PER_SPAN = 2_000;

/** Why the request is not taken. Only 408, 429 and 503 make a client send it again. */
class Refused extends Data.TaggedError("Refused")<{
  readonly status: number;
  readonly message: string;
  readonly reason: Refusal;
  readonly retryAfter?: number;
}> {}

const answer = (bytes: Uint8Array, status: number, headers: Record<string, string> = {}): Response =>
  HttpServerResponse.uint8Array(bytes, { status, contentType: PROTOBUF, headers });
const failure = (status: number, message: string, retryAfter?: number) =>
  answer(encodeStatus(message), status, retryAfter === undefined ? {} : { "retry-after": String(retryAfter) });

const inflate = (bytes: Uint8Array) =>
  Effect.callback<Uint8Array, Refused>((resume) => {
    // It stops as soon as there is more than that, however small the request was.
    gunzip(bytes, { maxOutputLength: LIMITS.decompressedBytes }, (error, result) => {
      if (!error) return resume(Effect.succeed(result));
      const large = (error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE";
      resume(
        Effect.fail(
          large
            ? new Refused({
                status: 413,
                reason: "too_large",
                message: `The request is larger than ${LIMITS.decompressedBytes / MIB} MiB once decompressed. Send smaller batches`,
              })
            : new Refused({ status: 400, reason: "malformed", message: "The body is not valid gzip" }),
        ),
      );
    });
  });

/** Runs work that pauses, and lets the server answer others at each pause. */
const inTurns = <T>(steps: Generator<void, T>) =>
  Effect.gen(function* () {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      yield* Effect.yieldNow;
    }
  });

/** What the log of the sender shows. It has no text that came in the spans. */
const explain = (rejected: Stored["rejected"], sender: Sender) => {
  const why: Record<Rejection, string> = {
    invalid_id: "its trace, span or parent ID is not valid",
    invalid_time: "it has no start, ends before it starts or lasts more than 30 days",
    too_old: "it started before the days that the server keeps",
    in_future: "it starts more than an hour from now, so check the clock",
    no_service: "it has no service.name, so set OTEL_SERVICE_NAME",
    invalid_service: "its service.name is not valid",
    other_service: `its service.name is not the one of the credential (${sender.service})`,
    other_environment: `its deployment.environment.name is not the one of the credential (${sender.environment})`,
    too_many_services: `the app already has ${LIMITS.sourcesPerApp} services with spans`,
    too_many_spans: "the request had too many spans, so send smaller batches",
    storage_full: "the space for traces is full",
  };
  const parts = (Object.entries(rejected) as [Rejection, number][]).map(([reason, n]) => `${n} (${reason}): ${why[reason]}`);
  return parts.length > 0 ? `Spans not stored: ${parts.join("; ")}` : null;
};

/**
 * OTLP/HTTP for backends (protocol/backend-traces.md). Logs would be another route here, with the same credentials.
 */
export const otlpRoutes = ({ add, post }: Router, services: Services) => {
  const { backendConfig, backendCredentials, backendLimits, backendTraces } = services;
  // One at a time: there is one connection that writes, and only one decompressed body in memory.
  const turn = Semaphore.makeUnsafe(1);

  const receive = (c: Ctx, sender: Sender) =>
    Effect.gen(function* () {
      const type = c.header("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (type !== PROTOBUF)
        return yield* new Refused({
          status: 415,
          reason: "unsupported",
          message: `Pulso takes OTLP as binary Protobuf (${PROTOBUF}). Set OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`,
        });
      const encoding = c.header("content-encoding")?.trim().toLowerCase() || "identity";
      if (encoding !== "gzip" && encoding !== "identity")
        return yield* new Refused({
          status: 415,
          reason: "unsupported",
          message: "Pulso takes only gzip, or no compression",
        });
      const wait = backendLimits.retryAfter(sender.app_id, sender.id);
      if (wait !== null)
        return yield* new Refused({
          status: 429,
          reason: "rate_limited",
          message: "Too many spans. Sample them, or raise PULSO_TRACE_SPANS_PER_MINUTE",
          retryAfter: wait,
        });
      const leave = backendLimits.enter(sender.id);
      if (!leave)
        return yield* new Refused({
          status: 503,
          reason: "busy",
          message: "Too many requests at the same time",
          retryAfter: yield* Random.nextIntBetween(1, 3),
        });
      return yield* Effect.gen(function* () {
        const sent = yield* c.receive.pipe(
          Effect.timeoutOrElse({
            duration: LIMITS.bodyMs,
            orElse: () => Effect.fail(new Refused({ status: 408, reason: "timeout", message: "The body took too long" })),
          }),
        );
        return yield* turn.withPermit(
          Effect.gen(function* () {
            const body = encoding === "gzip" && sent.byteLength > 0 ? yield* inflate(sent) : sent;
            const cost = Math.ceil(body.byteLength / BYTES_PER_SPAN);
            const request = yield* inTurns(readTraceRequest(body)).pipe(
              Effect.catchDefect((defect) => {
                backendLimits.charge(sender.app_id, sender.id, cost);
                return defect instanceof Malformed
                  ? Effect.fail(
                      new Refused({
                        status: 400,
                        reason: "malformed",
                        message: `Not a valid ExportTraceServiceRequest: ${defect.message}`,
                      }),
                    )
                  : Effect.die(defect);
              }),
            );
            backendLimits.charge(sender.app_id, sender.id, Math.max(request.spans, cost));
            const stored = yield* inTurns(backendTraces.store(sender, request));
            if (stored === null) return failure(401, "The credential was revoked");
            const rejected = Object.values(stored.rejected).reduce((sum, n) => sum + n, 0);
            return answer(encodeExportResponse(rejected, explain(stored.rejected, sender)), 200);
          }),
        );
      }).pipe(Effect.ensuring(Effect.sync(leave)));
    }).pipe(
      Effect.catchTags({
        BodyTooLarge: () =>
          new Refused({
            status: 413,
            reason: "too_large",
            message: `The request is larger than ${LIMITS.bodyBytes / MIB} MiB. Send smaller batches, or use gzip`,
          }),
        BodyLost: () => new Refused({ status: 400, reason: "malformed", message: "The body did not arrive whole" }),
      }),
      Effect.catchTag("Refused", ({ status, message, reason, retryAfter }) =>
        Effect.sync(() => {
          backendTraces.refuse(sender, reason);
          return failure(status, message, retryAfter);
        }),
      ),
      // The database is busy or its disk is full. What was stored stays, and does not count twice when it comes again.
      Effect.catchCause((cause) =>
        Effect.logError("Backend spans were not stored", cause).pipe(
          Effect.andThen(Effect.ignoreCause(Effect.sync(() => backendTraces.refuse(sender, "failed")))),
          Effect.as(failure(503, "Pulso could not store the spans", LIMITS.bodyMs / 1_000)),
        ),
      ),
    );

  post(
    "/v1/traces",
    (c) => {
      if (!backendConfig.enabled) return failure(403, "This server does not take traces (PULSO_TRACES=off)");
      const sender = backendCredentials.authenticate(c.header("authorization"), "traces");
      return sender ? receive(c, sender) : failure(401, "Send the credential of a backend: Authorization: Bearer otlp_…");
    },
    { limit: LIMITS.bodyBytes, unread: true, cors: false },
  );
  // Without this, the preflight of /v1/* would let a page send what only a backend may.
  add("OPTIONS", "/v1/traces", () => HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } }), { cors: false });
};
