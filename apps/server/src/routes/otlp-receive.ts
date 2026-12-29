import { gunzip } from "node:zlib";
import { Data, Effect, Random, Semaphore } from "effect";
import { HttpServerResponse } from "effect/http";
import type { BackendCredentials, Sender } from "../backend-credentials.ts";
import type { BackendLimits } from "../backend-limits.ts";
import type { Refusal, Signal } from "../backend-signals.ts";
import { BACKEND_LIMITS as LIMITS } from "../backend-trace-schemas.ts";
import { Malformed } from "../otlp-common.ts";
import { encodeExportResponse, encodeStatus } from "../otlp-wire.ts";
import type { Ctx, Response } from "./http.ts";
import type { Router } from "./router.ts";

const PROTOBUF = "application/x-protobuf";
const MIB = 1_048_576;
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

/** Runs work that pauses, and lets the server answer others at each pause. */
const inTurns = <T>(steps: Generator<void, T>) =>
  Effect.gen(function* () {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      yield* Effect.yieldNow;
    }
  });

/** What tells one signal from another. Everything else is the same for all. */
export interface Receiver<Request> {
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
  readonly read: (body: Uint8Array) => Generator<void, Request>;
  readonly count: (request: Request) => number;
  /** Null when the credential was revoked, or may no longer write this, meanwhile. */
  readonly store: (sender: Sender, request: Request) => Generator<void, { readonly rejected: Record<string, number> } | null>;
  readonly refuse: (sender: Sender, reason: Refusal) => void;
  /** Why some were not stored, for whoever reads the log of the sender. It has no text that came in the request. */
  readonly why: (sender: Sender) => Record<string, string>;
}

/**
 * Takes one signal of OTLP/HTTP from backends. Each one has its own turn, places, limits and space, so a noisy one never
 * leaves another waiting.
 */
export const receiveOtlp = <Request>(
  { add, post }: Router,
  { credentials, receiver }: { credentials: BackendCredentials; receiver: Receiver<Request> },
) => {
  const { signal, path, records, limits } = receiver;
  // One at a time: there is one connection that writes, and only one decompressed body in memory.
  const turn = Semaphore.makeUnsafe(1);

  /** What the log of the sender shows. */
  const explain = (rejected: Record<string, number>, sender: Sender) => {
    const why = receiver.why(sender);
    const parts = Object.entries(rejected).map(([reason, n]) => `${n} (${reason}): ${why[reason]}`);
    return parts.length > 0 ? `${records[0]!.toUpperCase()}${records.slice(1)} not stored: ${parts.join("; ")}` : null;
  };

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
            const request = yield* inTurns(receiver.read(body)).pipe(
              Effect.catchDefect((defect) => {
                limits.charge(sender.app_id, sender.id, cost);
                return defect instanceof Malformed
                  ? Effect.fail(
                      new Refused({
                        status: 400,
                        reason: "malformed",
                        message: `Not a valid ${receiver.message}: ${defect.message}`,
                      }),
                    )
                  : Effect.die(defect);
              }),
            );
            limits.charge(sender.app_id, sender.id, Math.max(receiver.count(request), cost));
            const stored = yield* inTurns(receiver.store(sender, request));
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
          receiver.refuse(sender, reason);
          return failure(status, message, retryAfter);
        }),
      ),
      // The database is busy or its disk is full. What was stored stays, and does not count twice when it comes again.
      Effect.catchCause((cause) =>
        Effect.logError(`Backend ${records} were not stored`, cause).pipe(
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
