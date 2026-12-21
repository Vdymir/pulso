import type { FetchLike } from "./types.js";
import { isRecord, monotonic, unref } from "./util.js";

export const REQUEST_TIMEOUT_MS = 15_000;
/** Ritmo de subida supuesto para alargar el timeout de un envío grande (~25 KB/s). */
const UPLOAD_CHARS_PER_MS = 25;
/** The queued uploads. Only these can be throttled: flags and survey fetches ignore the pause. */
const QUEUED_PATHS = new Set(["/v1/ingest", "/v1/feedback", "/v1/surveys/responses"]);
const MAX_PAUSE_MS = 60 * 60_000;

/** `Retry-After` in whole seconds as milliseconds, capped at one hour. Anything else (a date, a sign, a decimal) is 0. */
const retryAfterMs = (value: string | null | undefined): number =>
  value && /^\d+$/.test(value.trim()) ? Math.min(Number(value) * 1000, MAX_PAUSE_MS) : 0;

export interface Reply {
  status: number;
  ok: boolean;
  data: unknown;
}

/** sent: entregado · retry: red/timeout/5xx/429 · invalid: 400/413/422 · rejected: otro 4xx (clave revocada…) */
export type SendResult = "sent" | "retry" | "invalid" | "rejected";

export class TimeoutError extends Error {}

export class PulsoClosedError extends Error {
  override name = "PulsoClosedError";
  constructor() {
    super("The Pulso client is closed");
  }
}

export class PulsoDisabledError extends Error {
  override name = "PulsoDisabledError";
  constructor() {
    super("Pulso is disabled: publicKey/endpoint is missing or enabled is false");
  }
}

/** Un 2xx solo cuenta como entregado si es 204 o JSON: un portal cautivo responde 200 con HTML. */
export const delivered = (reply: Reply): boolean => reply.ok && (reply.status === 204 || isRecord(reply.data));

export const classify = (reply: Reply): SendResult => {
  if (reply.ok) return delivered(reply) ? "sent" : "retry";
  if (reply.status === 408 || reply.status === 429 || reply.status >= 500) return "retry";
  return reply.status === 400 || reply.status === 413 || reply.status === 422 ? "invalid" : "rejected";
};

const parseJson = (text: string): unknown => {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export interface Transport {
  post(path: string, body: unknown, opts?: { keepalive?: boolean }): Promise<Reply>;
  /** Milliseconds left of the pause the server asked for with `Retry-After`, or 0. */
  pausedMs(): number;
  close(): void;
}

/**
 * Todas las peticiones son POST con `content-type: text/plain` y la clave pública en la query:
 * así son "simple requests" de CORS y el navegador no hace un preflight OPTIONS por cada envío.
 * Los datos del usuario (userId…) van en el cuerpo, nunca en la URL (que acaba en logs de proxies).
 */
export const createTransport = (opts: {
  compression?: boolean;
  endpoint: string;
  publicKey: string;
  fetch: FetchLike;
}): Transport => {
  const controllers = new Set<AbortController>();
  let closed = false;
  // In memory only. Start and length rather than a deadline: a clock set back ends the pause instead of extending it.
  let pausedAt = 0;
  let pauseMs = 0;
  const pausedMs = () => {
    const elapsed = monotonic() - pausedAt;
    return elapsed >= 0 && elapsed < pauseMs ? Math.ceil(pauseMs - elapsed) : 0;
  };
  return {
    pausedMs,
    async post(path, body, { keepalive = false } = {}) {
      if (closed) throw new PulsoClosedError();
      const queued = QUEUED_PATHS.has(path);
      // Answered like the server would, without a request: every caller keeps what it has for later.
      if (queued && pausedMs() > 0) return { status: 429, ok: false, data: null };
      const text = JSON.stringify(body);
      let payload: string | ArrayBuffer = text;
      if (
        opts.compression &&
        path === "/v1/ingest" &&
        !keepalive &&
        text.length >= 4096 &&
        typeof CompressionStream !== "undefined"
      ) {
        try {
          const blob = new Blob([text]);
          const packed = await new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
          if (packed.byteLength < blob.size * 0.9) payload = packed;
        } catch {
          /* El entorno sólo admite texto. */
        }
      }
      if (closed) throw new PulsoClosedError();
      const controller = new AbortController();
      let timedOut = false;
      const timer = unref(
        setTimeout(
          () => {
            timedOut = true;
            controller.abort();
          },
          REQUEST_TIMEOUT_MS + Math.ceil(text.length / UPLOAD_CHARS_PER_MS),
        ),
      );
      controllers.add(controller);
      try {
        const res = await opts.fetch(
          `${opts.endpoint}${path}?key=${encodeURIComponent(opts.publicKey)}${typeof payload === "string" ? "" : "&gzip=1"}`,
          {
            method: "POST",
            headers: { "content-type": "text/plain;charset=UTF-8" },
            body: payload,
            signal: controller.signal,
            ...(keepalive ? { keepalive: true } : {}),
          },
        );
        if (queued && (res.status === 429 || res.status === 503)) {
          const wait = retryAfterMs(res.headers?.get("retry-after"));
          if (wait > pausedMs()) {
            pausedAt = monotonic();
            pauseMs = wait;
          }
        }
        const data = res.status === 204 ? null : parseJson(await res.text());
        return { status: res.status, ok: res.ok, data };
      } catch (e) {
        if (timedOut) throw new TimeoutError(`request timed out at ${path}`);
        throw e;
      } finally {
        clearTimeout(timer);
        controllers.delete(controller);
      }
    },
    close() {
      closed = true;
      for (const c of controllers) c.abort();
      controllers.clear();
    },
  };
};
