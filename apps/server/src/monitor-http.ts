// One request of a monitor, to an address that was already checked. It opens the socket itself instead of using fetch:
// fetch would look the name up again, and a name can point somewhere else by then (DNS rebinding).

// @effect-diagnostics-next-line nodeBuiltinImport:off -- the only client in Bun that connects to a given address.
import http from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the same, over TLS.
import https from "node:https";
// The resolver of the system, which knows Docker and /etc/hosts.
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import type { TLSSocket } from "node:tls";
import { Data, Effect } from "effect";
import { hostOf, parseIp } from "./monitor-address.ts";
import type { CheckReason } from "./monitor-schemas.ts";
import { datesOf, NO_DATES, problemOf, type SeenCertificate } from "./monitor-tls.ts";

export const MAX_HEADER_BYTES = 16 * 1024;
export const MAX_BODY_BYTES = 64 * 1024;

/** Why there was no answer. Nothing else of the original error is kept: it may name addresses. */
export class CheckFailure extends Data.TaggedError("CheckFailure")<{
  readonly reason: CheckReason;
  /** The address took the connection, so another address of the same host would not be a fairer try. */
  readonly connected?: boolean;
}> {}

export interface Exchange {
  readonly url: URL;
  /** Where to connect. The host of the URL is only used for the Host header and the certificate. */
  readonly address: string;
  readonly method: "GET" | "HEAD";
  /** Read the start of the body. Otherwise the connection is closed when the headers arrive. */
  readonly readBody: boolean;
  readonly connectTimeoutMs: number;
  /** Called with the certificate of this connection, valid or not, before the request goes out. */
  readonly onCertificate?: (seen: SeenCertificate) => void;
}
export interface Answer {
  readonly status: number;
  readonly location: string | null;
  /** At most MAX_BODY_BYTES, or null when it was not asked for or came compressed, which was not asked for either. */
  readonly body: Buffer | null;
}
export type Transport = (exchange: Exchange) => Effect.Effect<Answer, CheckFailure>;
export type Resolver = (host: string) => Effect.Effect<readonly string[], CheckFailure>;

/** Pulso itself could not get out. */
const NO_ROUTE = new Set(["ENETUNREACH", "ENETDOWN", "EADDRNOTAVAIL"]);
const TLS_ERROR = /CERT|TLS|SSL|SIGNED|EPROTO/;

/** `ca` replaces the trusted authorities. Only tests use it. */
export const createTransport =
  (options: { ca?: string } = {}): Transport =>
  ({ url, address, method, readBody, connectTimeoutMs, onCertificate }) =>
    Effect.callback((resume) => {
      const secure = url.protocol === "https:";
      const host = hostOf(url);
      let connected = false;
      let encrypted = false;
      let settled = false;
      const finish = (result: Effect.Effect<Answer, CheckFailure>) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request.destroy();
        resume(result);
      };
      const fail = (reason: CheckReason) => finish(Effect.fail(new CheckFailure({ reason, connected })));
      const onError = (error: NodeJS.ErrnoException & { cert?: unknown }) => {
        const code = error.code ?? "";
        const problem = secure && !encrypted && !settled ? problemOf(code) : null;
        // The runtime only gives the certificate when its name is the problem.
        if (problem) onCertificate?.({ problem, ...(error.cert ? datesOf(error.cert) : NO_DATES) });
        if (!connected && NO_ROUTE.has(code)) fail("no_network");
        else if (code.startsWith("HPE_")) fail("bad_response");
        else if (secure && !encrypted && (connected || TLS_ERROR.test(code))) fail("tls");
        else fail("connection");
      };
      const settings: https.RequestOptions = {
        host: address,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        // A connection of its own, so that none is reused for a destination that nobody checked.
        agent: false,
        maxHeaderSize: MAX_HEADER_BYTES,
        headers: {
          host: url.host,
          "user-agent": "Pulso-Monitor",
          accept: "*/*",
          "accept-encoding": "identity",
          connection: "close",
        },
      };
      const onResponse = (response: http.IncomingMessage) => {
        encrypted = true;
        const { location, "content-encoding": encoding } = response.headers;
        const answer = (body: Buffer | null) =>
          finish(Effect.succeed({ status: response.statusCode ?? 0, location: location ?? null, body }));
        // Never decompressed: a small answer could become a huge one.
        if (!readBody || (encoding !== undefined && encoding.toLowerCase() !== "identity")) return answer(null);
        const chunks: Buffer[] = [];
        let size = 0;
        const read = () => Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES);
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= MAX_BODY_BYTES) answer(read());
        });
        response.on("end", () => answer(read()));
        response.on("error", onError);
        // The other side left in the middle of the body.
        response.on("close", () => fail("connection"));
      };
      const request = secure
        ? https.request(
            {
              ...settings,
              // The certificate must be valid for the host that was asked for, not for the address.
              rejectUnauthorized: true,
              ...(parseIp(host) ? {} : { servername: host }),
              ...(options.ca === undefined ? {} : { ca: options.ca }),
            },
            onResponse,
          )
        : http.request(settings, onResponse);
      // @effect-diagnostics-next-line globalTimersInEffect:off -- it belongs to the socket, and `finish` clears it.
      const timer = setTimeout(() => {
        if (!connected) fail("timeout");
      }, connectTimeoutMs);
      request.on("socket", (socket) => {
        socket.on("connect", () => {
          connected = true;
        });
        socket.on("secureConnect", () => {
          encrypted = true;
          if (!settled) onCertificate?.({ problem: null, ...datesOf((socket as TLSSocket).getPeerCertificate()) });
        });
      });
      request.on("error", onError);
      request.on("close", () => fail("connection"));
      request.end();
      return Effect.sync(() => {
        settled = true;
        clearTimeout(timer);
        request.destroy();
      });
    });

/** Every address of a name. Only a clear "it does not exist" speaks about the service: the rest is about our resolver. */
export const systemResolver: Resolver = (host) =>
  Effect.tryPromise({
    try: () => lookup(host, { all: true, order: "verbatim" }),
    catch: (error) => {
      const { code } = error as NodeJS.ErrnoException;
      return new CheckFailure({ reason: code === "ENOTFOUND" || code === "ENODATA" ? "dns_not_found" : "dns_unavailable" });
    },
  }).pipe(Effect.map((found) => found.map(({ address }) => address)));

/** Whether this machine has any address that could reach another one. */
export const hasNetwork = () =>
  Object.values(networkInterfaces()).some((list) =>
    list?.some(({ address, internal }) => !internal && !/^(fe80:|169\.254\.)/i.test(address)),
  );
