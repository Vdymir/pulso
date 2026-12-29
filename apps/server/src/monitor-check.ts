// Asks one URL and says whether the answer is the expected one. Nothing of the answer leaves this file but its status.
import { Effect, Option } from "effect";
import { type Destinations, hostOf, isLoopback, parseIp } from "./monitor-address.ts";
import { type Answer, CheckFailure, type Resolver, type Transport } from "./monitor-http.ts";
import type { CheckedCertificate } from "./monitor-certificates.ts";
import type { CertificateProblem } from "./monitor-history-schemas.ts";
import { type CheckReason, type CheckResult, isExpectedStatus, isInconclusive, type MonitorInput } from "./monitor-schemas.ts";
import type { Inspector, SeenCertificate } from "./monitor-tls.ts";

export interface CheckDeps {
  readonly destinations: Destinations;
  readonly resolve: Resolver;
  readonly transport: Transport;
  readonly hasNetwork: () => boolean;
  readonly now: () => number;
  /** Called before each request, redirects included. */
  readonly onRequest: () => void;
  /** Called once at most, with the certificate that matters most of those that the check saw. */
  readonly onCertificate?: (certificate: CheckedCertificate) => void;
  /** Reads a refused certificate with one more handshake, when `mayInspect` says that it is worth it. */
  readonly inspect?: Inspector;
  readonly mayInspect?: (problem: CertificateProblem) => boolean;
}
export type CheckTarget = Pick<MonitorInput, "url" | "method" | "timeoutMs" | "expectedStatus" | "expectedText" | "maxRedirects">;

/** Addresses of one host to try. A host that has IPv6 and a server that does not are a common pair. */
const MAX_ADDRESSES = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_LOCATION = 2_048;
/** What one more handshake may take, within the timeout of the check. */
const INSPECT_MS = 3_000;

/** Where a redirect leads, or null when it is not a place that a monitor goes to. */
const nextUrl = (from: URL, location: string | null) => {
  if (!location || location.length > MAX_LOCATION || !URL.canParse(location, from.href)) return null;
  const url = new URL(location, from);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  // What was asked for over TLS does not continue without it.
  return from.protocol === "https:" && url.protocol === "http:" ? null : url;
};

export const check = Effect.fnUntraced(function* (target: CheckTarget, deps: CheckDeps) {
  const startedAt = deps.now();
  /** For what is on this same machine, having no network explains nothing. */
  let local = false;
  let status: number | null = null;
  const refuse = (reason: CheckReason) => Effect.fail(new CheckFailure({ reason }));

  const certificates: (SeenCertificate & { url: URL; address: string; redirects: number })[] = [];

  const ask = Effect.fnUntraced(function* (url: URL, redirects: number) {
    deps.onRequest();
    const host = hostOf(url);
    const addresses = parseIp(host) ? [host] : yield* deps.resolve(host);
    if (addresses.length === 0) return yield* refuse("dns_not_found");
    // One bad address among good ones is enough: the name belongs to whoever wrote it there.
    if (!addresses.every((address) => deps.destinations.permits(url, address))) return yield* refuse("blocked");
    local = addresses.every(isLoopback);
    const tries = addresses.slice(0, MAX_ADDRESSES);
    let failure = new CheckFailure({ reason: "connection" });
    for (const [i, address] of tries.entries()) {
      const left = target.timeoutMs - (deps.now() - startedAt);
      const result = yield* Effect.result(
        deps.transport({
          url,
          address,
          method: target.method,
          readBody: target.expectedText !== null,
          connectTimeoutMs: Math.max(left / (tries.length - i), 1),
          onCertificate: (seen) => certificates.push({ ...seen, url, address, redirects }),
        }),
      );
      if (result._tag === "Success") return result.success;
      // Having no route to one of them says less than how another one failed.
      if (i === 0 || result.failure.reason !== "no_network") failure = result.failure;
      if (failure.connected) break;
    }
    return yield* failure;
  });

  const verdict = Effect.gen(function* () {
    let url = new URL(target.url);
    let answer: Answer = yield* ask(url, 0);
    for (let hop = 0; target.maxRedirects > 0 && REDIRECTS.has(answer.status); hop++) {
      const next = nextUrl(url, answer.location);
      if (!next || hop >= target.maxRedirects) return yield* refuse("redirects");
      url = next;
      answer = yield* ask(url, hop + 1);
    }
    status = answer.status;
    if (!isExpectedStatus(target.expectedStatus, answer.status)) return yield* refuse("status");
    if (target.expectedText === null) return;
    if (answer.body === null) return yield* refuse("bad_response");
    if (!answer.body.toString("utf8").includes(target.expectedText)) return yield* refuse("text");
  });

  const result = yield* verdict.pipe(
    Effect.timeoutOption(target.timeoutMs),
    Effect.map(Option.match({ onNone: (): CheckReason => "timeout", onSome: () => null })),
    Effect.catchTag("CheckFailure", (failure) => Effect.succeed(failure.reason)),
  );
  // Without a network everything looks down.
  const unreachable = result !== null && ["timeout", "connection", "dns_not_found", "dns_unavailable"].includes(result);
  const reason = unreachable && !local && !deps.hasNetwork() ? "no_network" : result;
  const at = deps.now();

  // A refused certificate ends the check. Without one, the first that expires is the one to watch.
  const first = (validTo: number | null) => validTo ?? Number.POSITIVE_INFINITY;
  const seen =
    certificates.find((c) => c.problem !== null) ?? certificates.toSorted((a, b) => first(a.validTo) - first(b.validTo))[0];
  if (seen) {
    const { url, address, ...certificate } = seen;
    const left = Math.min(target.timeoutMs - (at - startedAt), INSPECT_MS);
    const { problem } = seen;
    const inspected =
      problem !== null && seen.validTo === null && left > 0 && deps.inspect !== undefined && deps.mayInspect?.(problem) === true;
    if (inspected) deps.onRequest();
    const dates = inspected ? yield* deps.inspect({ url, address, timeoutMs: left }) : {};
    deps.onCertificate?.({ ...certificate, ...dates, inspected });
  }

  return {
    at,
    outcome: reason === null ? "ok" : isInconclusive(reason) ? "inconclusive" : "failed",
    reason,
    status: reason === null || reason === "status" || reason === "text" || reason === "bad_response" ? status : null,
    // How long a refused lookup took says something about the network that it was refused for.
    durationMs: reason === "blocked" ? null : Math.max(at - startedAt, 0),
  } satisfies CheckResult;
});
