import { gunzip } from "node:zlib";
import { Cause, Data, Effect, Random, Semaphore } from "effect";
import { HttpServerResponse } from "effect/http";
import type { BackendCredentials, Sender } from "../backend-credentials.ts";
import type { Counts } from "../backend-intake.ts";
import type { BackendLimits } from "../backend-limits.ts";
import type { Refusal, Signal } from "../backend-signals.ts";
import { BACKEND_LIMITS as LIMITS } from "../backend-trace-schemas.ts";
import type { Disk } from "../disk.ts";
import { encodeExportResponse, encodeStatus } from "../otlp-wire.ts";
import type { TelemetryResult } from "../telemetry-engine.ts";
import type { TelemetryWriter } from "../telemetry-writer.ts";
import type { Ctx, Response } from "./http.ts";
import type { Router } from "./router.ts";

const PROTOBUF = "application/x-protobuf";
const MIB = 1_048_576;
/** How long a client waits when the disk has no room or the file cannot be written. Not all come back at once. */
const PAUSE_SECONDS = [30, 90] as const;
/** What a request counts for each of these bytes, because reading many bytes costs even when there are few records. */
const BYTES_PER_RECORD = 2_000;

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

/** What tells one signal from another. Everything else is the same for all. */
export interface Receiver {
  readonly signal: Signal;
  readonly path: `/v1/${Signal}`;
  /** What each record is called, and the message of opentelemetry-proto that has them. */
  readonly records: string;
  readonly message: string;
  readonly enabled: boolean;
  /** The variable of the operator that turns it off. */
  readonly variable: string;
  readonly tooMany: string;
  readonly limits: BackendLimits;
  /** Writes down what came of a request, in the main database. */
  readonly stored: (sender: Sender, came: NonNullable<TelemetryResult["stored"]>) => void;
  readonly refuse: (sender: Sender, reason: Refusal) => void;
  /** Why some were not stored, for whoever reads the log of the sender. It has no text that came in the request. */
  readonly why: (sender: Sender) => Record<string, string>;
}

/**
 * Takes one signal of OTLP/HTTP from backends. Each one has its own turn, places, limits and space, so a noisy one never
 * leaves another waiting.
 */
export const receiveOtlp = (
  { add, post }: Router,
  {
    credentials,
    writer,
    disk,
    redacted,
    noteUse,
    receiver,
  }: {
    credentials: BackendCredentials;
    writer: TelemetryWriter;
    disk: Disk;
    /** Extra names that the app chose to redact. */
    redacted: (appId: string) => readonly string[];
    /** Something is about to be in the file of the telemetry. */
    noteUse: () => void;
    receiver: Receiver;
  },
) => {
  const { signal, path, records, limits } = receiver;
  // One at a time, so there is only one decompressed body in memory.
  const turn = Semaphore.makeUnsafe(1);

  /** What the log of the sender shows. */
  const explain = (rejected: Counts<string>, sender: Sender) => {
    const why = receiver.why(sender);
    const parts = Object.entries(rejected).map(([reason, n]) => `${n} (${reason}): ${why[reason]}`);
    return parts.length > 0 ? `${records[0]!.toUpperCase()}${records.slice(1)} not stored: ${parts.join("; ")}` : null;
  };

  /** 503 makes the client keep them and send them again. */
  const later = (reason: "disk_full" | "unavailable") =>
    Random.nextIntBetween(...PAUSE_SECONDS).pipe(
      Effect.flatMap((retryAfter) =>
        Effect.fail(
          new Refused({
            status: 503,
            reason,
            message:
              reason === "disk_full" ? `The disk of Pulso has no room for ${records}` : `Pulso cannot store ${records} now`,
            retryAfter,
          }),
        ),
      ),
    );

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
      const stage = disk.stage();
      if (stage === "full" || stage === "telemetry_off") return yield* later("disk_full");
      const wait = limits.retryAfter(sender.app_id, sender.id);
      if (wait !== null)
        return yield* new Refused({ status: 429, reason: "rate_limited", message: receiver.tooMany, retryAfter: wait });
      const leave = limits.enter(sender.id);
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
            const cost = Math.ceil(body.byteLength / BYTES_PER_RECORD);
            // Before, so that a stop leaves it written. A file that cannot be opened gets nothing yet.
            if (writer.state().problem === null) noteUse();
            const result = yield* writer
              .run({
                kind: "store",
                signal,
                sender,
                body,
                redacted: redacted(sender.app_id),
                errorsOnly: stage === "errors_only",
              })
              .pipe(
                Effect.catchTag("TelemetryUnavailable", ({ problem, cause }) => {
                  limits.charge(sender.app_id, sender.id, cost);
                  if (problem === "disk_full") disk.failedNow("telemetry");
                  return Effect.logWarning(
                    `Backend ${records} have to wait: ${problem}`,
                    ...(cause === undefined ? [] : [cause]),
                  ).pipe(Effect.andThen(later(problem === "disk_full" ? "disk_full" : "unavailable")));
                }),
              );
            limits.charge(sender.app_id, sender.id, Math.max(result.records ?? 0, cost));
            if (result.malformed !== undefined)
              return yield* new Refused({
                status: 400,
                reason: "malformed",
                message: `Not a valid ${receiver.message}: ${result.malformed}`,
              });
            const { stored } = result;
            if (!stored) return failure(401, "The credential was revoked");
            noteUse();
            receiver.stored(sender, stored);
            const rejected = Object.values(stored.rejected).reduce<number>((sum, n = 0) => sum + n, 0);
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
        // Without room in the main database there is nowhere to count it.
        Effect.ignoreCause(Effect.sync(() => receiver.refuse(sender, reason))).pipe(
          Effect.as(failure(status, message, retryAfter)),
        ),
      ),
      // The database is busy or its disk is full. What was stored stays, and does not count twice when it comes again.
      Effect.catchCause((cause) =>
        Effect.logError(`Backend ${records} were not stored`, cause).pipe(
          Effect.andThen(Effect.sync(() => disk.failed(Cause.squash(cause)))),
          Effect.andThen(Effect.ignoreCause(Effect.sync(() => receiver.refuse(sender, "failed")))),
          Effect.as(failure(503, `Pulso could not store the ${records}`, LIMITS.bodyMs / 1_000)),
        ),
      ),
    );

  post(
    path,
    (c) => {
      if (!receiver.enabled) return failure(403, `This server does not take ${signal} (${receiver.variable}=off)`);
      const sender = credentials.authenticate(c.header("authorization"));
      if (!sender) return failure(401, "Send the credential of a backend: Authorization: Bearer otlp_…");
      return credentials.mayWrite(sender, signal)
        ? receive(c, sender)
        : failure(403, `This credential may not write ${signal}. Whoever manages the app can allow it in Pulso`);
    },
    { limit: LIMITS.bodyBytes, unread: true, cors: false },
  );
  // Without this, the preflight of /v1/* would let a page send what only a backend may.
  add("OPTIONS", path, () => HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } }), { cors: false });
};
