import type { FetchLike } from "./types.js";
import { isRecord, unref } from "./util.js";

export const REQUEST_TIMEOUT_MS = 15_000;
/** Ritmo de subida supuesto para alargar el timeout de un envío grande (~25 KB/s). */
const UPLOAD_CHARS_PER_MS = 25;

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
  return {
    async post(path, body, { keepalive = false } = {}) {
      if (closed) throw new PulsoClosedError();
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
