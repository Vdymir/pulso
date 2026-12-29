import { Data, Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import type { z } from "zod";
import type { Principal } from "../access.ts";
import { TELEMETRY_ADVICE, type TelemetryProblem } from "../telemetry-file.ts";

export type Response = HttpServerResponse.HttpServerResponse;

export class BodyTooLarge extends Data.TaggedError("BodyTooLarge") {}
/** The client left, or its body was cut. */
export class BodyLost extends Data.TaggedError("BodyLost") {}

/** Per-request helpers shared by every handler. */
export interface Ctx {
  readonly path: string;
  /** Who is calling /api. Null on public routes. */
  readonly principal: Principal | null;
  /** Client address for rate limits and the audit log, when the platform knows it. */
  readonly remote: string | undefined;
  /**
   * What the audit entry of this request records. Handlers fill in details, or the target and app of new things, and
   * set `skip` when a repeated request changed nothing.
   */
  readonly audit: { details: Record<string, unknown>; target?: string; appId?: string; skip?: boolean };
  query(name: string): string | undefined;
  /** Every query parameter, for routes that refuse the ones they do not know. */
  readonly queries: Readonly<Record<string, string>>;
  header(name: string): string | undefined;
  param(name: string): string;
  /** Raw body bytes, failing with BodyTooLarge above the route limit. */
  readonly bytes: Effect.Effect<Uint8Array, BodyTooLarge>;
  readonly text: Effect.Effect<string, BodyTooLarge>;
  /** On a route with `unread`, reads the body and stops as soon as it goes over the limit. */
  readonly receive: Effect.Effect<Uint8Array, BodyTooLarge | BodyLost>;
  /** JSON body, or undefined when it is missing or malformed. SDKs send text/plain to avoid CORS preflights. */
  readonly body: Effect.Effect<unknown, BodyTooLarge>;
}

export type Handler = (c: Ctx) => Response | Effect.Effect<Response, BodyTooLarge>;

export const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status });
export const noContent = () => HttpServerResponse.empty({ status: 204 });

/** For what is only about the backends, while their file cannot be read. The rest of Pulso goes on. */
export const telemetryDown = (problem: TelemetryProblem | null) =>
  json(
    {
      error: "The telemetry of the backends is not available",
      problem: problem ?? "failed",
      detail: TELEMETRY_ADVICE[problem ?? "failed"],
    },
    503,
  );

export const noStore = { "cache-control": "no-store" };

export const days = (c: Ctx) => Number(c.query("days") ?? 30);

export const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/**
 * The first validation problem, as "definition.conditions.0.value: value is required", for API clients. A bad
 * record key reports why the key was rejected rather than zod's generic "Invalid key in record".
 */
export const issueOf = (error: z.ZodError) => {
  const issue = error.issues[0];
  if (!issue) return undefined;
  const message = (issue.code === "invalid_key" ? issue.issues[0]?.message : undefined) ?? issue.message;
  return `${issue.path.join(".")}${issue.path.length ? ": " : ""}${message}`;
};
