// What a TLS certificate says about itself, and why a connection refused it. Only its dates and its hash leave this
// file: names and issuers are text that a stranger wrote.
import tls from "node:tls";
import { Effect } from "effect";
import { hostOf, parseIp } from "./monitor-address.ts";
import type { CertificateProblem } from "./monitor-history-schemas.ts";

export interface CertificateDates {
  readonly validFrom: number | null;
  readonly validTo: number | null;
  readonly fingerprint: string | null;
}
export interface SeenCertificate extends CertificateDates {
  /** Null when it is valid for the host. */
  readonly problem: CertificateProblem | null;
}
export const NO_DATES: CertificateDates = { validFrom: null, validTo: null, fingerprint: null };

/** The codes of OpenSSL, which Bun and Node use for what they refuse. Any other error of TLS is not about the certificate. */
const PROBLEMS: Record<string, CertificateProblem> = {
  CERT_HAS_EXPIRED: "expired",
  CERT_NOT_YET_VALID: "not_yet_valid",
  ERR_TLS_CERT_ALTNAME_INVALID: "other_name",
  HOSTNAME_MISMATCH: "other_name",
  DEPTH_ZERO_SELF_SIGNED_CERT: "self_signed",
  SELF_SIGNED_CERT_IN_CHAIN: "untrusted",
  UNABLE_TO_GET_ISSUER_CERT: "untrusted",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "untrusted",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "untrusted",
  CERT_UNTRUSTED: "untrusted",
  CERT_REJECTED: "other",
  CERT_REVOKED: "other",
  CERT_CHAIN_TOO_LONG: "other",
  CERT_SIGNATURE_FAILURE: "other",
  ERROR_IN_CERT_NOT_BEFORE_FIELD: "other",
  ERROR_IN_CERT_NOT_AFTER_FIELD: "other",
  INVALID_CA: "other",
  INVALID_PURPOSE: "other",
  PATH_LENGTH_EXCEEDED: "other",
};
export const problemOf = (code: string): CertificateProblem | null => (Object.hasOwn(PROBLEMS, code) ? PROBLEMS[code]! : null);

const dateOf = (text: unknown) => {
  const at = typeof text === "string" ? Date.parse(text) : Number.NaN;
  return Number.isNaN(at) ? null : at;
};
export const datesOf = (certificate: unknown): CertificateDates => {
  const { valid_from, valid_to, fingerprint256 } = (certificate ?? {}) as Record<string, unknown>;
  return {
    validFrom: dateOf(valid_from),
    validTo: dateOf(valid_to),
    fingerprint: typeof fingerprint256 === "string" && /^[0-9A-F:]{95}$/.test(fingerprint256) ? fingerprint256 : null,
  };
};

export interface Inspection {
  readonly url: URL;
  /** The address that was already checked and that showed the certificate. */
  readonly address: string;
  readonly timeoutMs: number;
}
export type Inspector = (inspection: Inspection) => Effect.Effect<CertificateDates>;

/**
 * Reads a certificate that the connection of a check already refused. The runtime closes that connection without saying
 * what was in it, so this makes one more handshake, to the same address and with the same name. It accepts any
 * certificate because nothing travels over it: it closes without sending or reading a byte.
 */
export const inspectCertificate: Inspector = ({ url, address, timeoutMs }) =>
  Effect.callback((resume) => {
    const host = hostOf(url);
    const finish = (dates: CertificateDates) => {
      clearTimeout(timer);
      socket.destroy();
      resume(Effect.succeed(dates));
    };
    const socket = tls.connect({
      host: address,
      port: Number(url.port) || 443,
      ...(parseIp(host) ? {} : { servername: host }),
      rejectUnauthorized: false,
    });
    // @effect-diagnostics-next-line globalTimersInEffect:off -- it belongs to the socket, and `finish` clears it.
    const timer = setTimeout(() => finish(NO_DATES), timeoutMs);
    socket.on("secureConnect", () => finish(datesOf(socket.getPeerCertificate())));
    socket.on("error", () => finish(NO_DATES));
    socket.on("close", () => finish(NO_DATES));
    return Effect.sync(() => {
      clearTimeout(timer);
      socket.destroy();
    });
  });
