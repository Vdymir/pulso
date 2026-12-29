// Sends the alert outbox, with retries, backoff and pauses per destination.

import { Effect, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { z } from "zod";
import type { Audit } from "./audit.ts";
import { type DB, parse } from "./db.ts";
import type { Notification, NotificationKind } from "./alert-text.ts";
import type { Destination } from "./alert-destinations.ts";
import { render } from "./alert-render.ts";
import type { OutboundRequest } from "./alert-request.ts";
import { createTickets, isTracker, type SendResult } from "./alert-tickets.ts";

/** Wait before each retry; after the last one the delivery is marked failed. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];
/** How long a destination's other notifications wait after it does not answer or says it gets too many. */
export const DESTINATION_PAUSE_MS = 60_000;
/** Longest wait a destination can ask for with Retry-After. */
export const MAX_RETRY_AFTER_MS = 6 * 3_600_000;
const REQUEST_TIMEOUT = "10 seconds";

export type DeliveryRow = {
  id: string;
  app_id: string;
  rule_id: string | null;
  destination: string;
  kind: NotificationKind;
  dedup_key: string;
  payload: string;
  status: "pending" | "sent" | "failed" | "suppressed";
  attempts: number;
  next_attempt_at: number | null;
  last_error: string | null;
  created_at: number;
  sent_at: number | null;
  digest_id: string | null;
};

/** What a Retry-After header asks to wait, in seconds or until a date. Zero when it is missing or makes no sense. */
export const retryAfterMs = (header: string | undefined, at: number) => {
  const value = header?.trim();
  if (!value) return 0;
  const wait = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - at;
  return Number.isFinite(wait) ? Math.min(Math.max(Math.ceil(wait), 0), MAX_RETRY_AFTER_MS) : 0;
};

/** Codes of WhatsApp errors that pass by themselves: limits, and Meta's own failures. Some come with an HTTP 400. */
const WHATSAPP_PASSING = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131056]);

/** What the body of an error says that its status does not. Only numbers, because the rest may quote the request. */
const answerSchema = z.object({
  /** Telegram: seconds to wait. */
  parameters: z.object({ retry_after: z.number().positive() }).optional().catch(undefined),
  /** WhatsApp. */
  error: z.object({ code: z.int() }).optional().catch(undefined),
});

/** Fetch-compatible function. Tests inject one so no notification leaves the process. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface AlertsOptions {
  destinations: readonly Destination[];
  /** Dashboard base URL for links in notifications. */
  publicUrl: string;
  audit: Audit;
  now?: () => number;
  /** Replaces the fetch implementation behind the HTTP client. Injected by tests. */
  fetch?: Fetch;
  /** The database cannot be written: this is a query worker, and the server already filled in what is below. */
  readOnly?: boolean;
}

/** Sends the deliveries that are due and records what happened to each. */
export const createDispatcher = (db: DB, opts: AlertsOptions, now: () => number) => {
  const byId = new Map(opts.destinations.map((d) => [d.id, d]));
  const q = {
    due: db.prepare(
      "SELECT * FROM alert_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?",
    ),
    nextAttempt: db.prepare("SELECT next_attempt_at at FROM alert_deliveries WHERE id = ?"),
    defer: db.prepare(
      "UPDATE alert_deliveries SET next_attempt_at = ? WHERE destination = ? AND status = 'pending' AND next_attempt_at < ?",
    ),
  };

  const deliverTicket = createTickets(db, now);

  /** Makes one request. Errors keep only a status, a code or a short reason, never a URL. */
  const send = Effect.fn("alerts.send")(function* (destination: Destination, request: OutboundRequest) {
    const response = yield* HttpClient.execute(
      HttpClientRequest.make(request.method ?? "POST")(request.url).pipe(
        HttpClientRequest.setHeaders(request.headers),
        HttpClientRequest.bodyText(request.body, "application/json"),
      ),
    ).pipe(
      Effect.timeoutOption(REQUEST_TIMEOUT),
      Effect.result,
      // Never follow redirects: a destination must not bounce Pulso to another host.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      // Nor send it the server's trace IDs, which the client adds by default.
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
      opts.fetch ? Effect.provideService(FetchHttpClient.Fetch, opts.fetch as typeof globalThis.fetch) : (self) => self,
    );
    const refused = (error: string, retry: boolean, pause: boolean, wait = 0, status?: number): SendResult => ({
      ok: false,
      error,
      retry,
      wait,
      pause,
      ...(status === undefined ? {} : { status }),
    });
    if (response._tag === "Failure" || Option.isNone(response.success))
      return refused(response._tag === "Failure" ? "network error" : "timeout", true, true);
    const { status, headers, json } = response.success.value;
    const ok = status >= 200 && status < 300;
    const tracker = isTracker(destination);
    const chat = destination.type === "telegram" || destination.type === "whatsapp";
    // The rest answer with nothing worth reading.
    const answer: unknown =
      (ok && tracker) || (!ok && chat)
        ? yield* json.pipe(
            Effect.timeout(REQUEST_TIMEOUT),
            Effect.orElseSucceed(() => null),
          )
        : null;
    if (ok) return { ok, answer } satisfies SendResult;
    const said = answerSchema.safeParse(answer).data;
    const seconds = said?.parameters?.retry_after;
    const code = said?.error?.code;
    // GitHub's limits can come as a 403, and the hourly one only says when it ends.
    const spent = destination.type === "github" && status === 403 && headers["x-ratelimit-remaining"] === "0";
    const reset = spent ? Math.max(Number(headers["x-ratelimit-reset"]) - now() / 1000, 0) || undefined : undefined;
    const wait = retryAfterMs(headers["retry-after"] ?? (seconds ?? reset)?.toString(), now());
    const limited =
      status === 429 ||
      spent ||
      (destination.type === "github" && status === 403 && wait > 0) ||
      (code !== undefined && WHATSAPP_PASSING.has(code));
    // Limits, timeouts and server errors may pass; other answers (bad URL, revoked webhook) will not. An email API
    // answers 409 while it still works on an earlier attempt with the same idempotency key.
    const passing = limited || status === 408 || status >= 500 || (status === 409 && destination.type === "email");
    return refused(code === undefined ? `HTTP ${status}` : `HTTP ${status} (${code})`, passing, limited, wait, status);
  });

  /** Sends one delivery and records the outcome. */
  const deliver = Effect.fn("alerts.deliver")(function* (row: DeliveryRow) {
    const destination = byId.get(row.destination);
    const attempts = row.attempts + 1;
    const fail = (error: string, retry: boolean, wait = 0) => {
      const delay = RETRY_DELAYS_MS[attempts - 1];
      if (retry && delay !== undefined) {
        db.prepare("UPDATE alert_deliveries SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?").run(
          attempts,
          now() + Math.max(delay, wait),
          error,
          row.id,
        );
        return "retry" as const;
      }
      db.prepare(
        "UPDATE alert_deliveries SET status = 'failed', attempts = ?, next_attempt_at = NULL, last_error = ? WHERE id = ?",
      ).run(attempts, error, row.id);
      opts.audit.record({
        action: "alert.failed",
        actor: null,
        appId: row.app_id,
        target: row.destination,
        details: { kind: row.kind, attempts, error, ...(row.rule_id ? { rule: row.rule_id } : {}) },
      });
      return "failed" as const;
    };
    if (!destination) return fail("destination not configured", false);
    const n = parse<Notification>(row.payload);
    if (!n) return fail("invalid payload", false);
    const result = isTracker(destination)
      ? yield* deliverTicket(destination, n, (request) => send(destination, request))
      : yield* send(destination, render(destination, n, row.id, now()));
    if (!result.ok) {
      // The rest of this destination's queue waits too, without using up attempts: insisting on a channel that is over
      // its limit can get Pulso blocked, and one that does not answer would hold up the others for each timeout.
      if (result.pause) {
        const until = now() + Math.max(result.wait, DESTINATION_PAUSE_MS);
        q.defer.run(until, row.destination, until);
      }
      return fail(result.error, result.retry, result.wait);
    }
    db.prepare(
      "UPDATE alert_deliveries SET status = 'sent', attempts = ?, sent_at = ?, next_attempt_at = NULL, last_error = NULL WHERE id = ?",
    ).run(attempts, now(), row.id);
    return "sent" as const;
  });

  /** Sends every delivery that is due, one at a time. */
  const dispatch = Effect.fn("alerts.dispatch")(function* (limit = 25) {
    const rows = q.due.all(now(), limit) as DeliveryRow[];
    const outcomes = { sent: 0, retry: 0, failed: 0 };
    for (const row of rows) {
      // An earlier one in this pass may have put its destination on hold.
      if (Number((q.nextAttempt.get(row.id) as { at: number | null }).at) > now()) continue;
      outcomes[yield* deliver(row)]++;
    }
    return outcomes;
  });

  /** Sends something that is not of an app, and so is not in the outbox. The caller keeps the result and tries again. */
  const sendOnce = (id: string, n: Notification, deliveryId: string) => {
    const destination = byId.get(id);
    return destination
      ? send(destination, render(destination, n, deliveryId, now()))
      : Effect.succeed<SendResult>({ ok: false, error: "destination not configured", retry: false, wait: 0, pause: false });
  };

  return { dispatch, sendOnce };
};
