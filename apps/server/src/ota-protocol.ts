// The HTTP side of the Expo Updates v1 protocol: content negotiation, structured headers and the multipart body.
// https://docs.expo.dev/technical-specs/expo-updates-1/
import { SIGNATURE_ALGORITHM } from "./ota-schemas.ts";
import { token } from "./util.ts";

/** Response formats, in the order the server prefers them when the client has no preference. */
const FORMATS = ["multipart/mixed", "application/expo+json", "application/json"] as const;
export type Format = (typeof FORMATS)[number];

/** The client's weight for a format: the one of the most specific range that covers it, or 0. */
const weightOf = (format: Format, ranges: { type: string; q: number }[]) => {
  const candidates = [format, `${format.split("/")[0]}/*`, "*/*"];
  for (const candidate of candidates) {
    const range = ranges.find((r) => r.type === candidate);
    if (range) return range.q;
  }
  return 0;
};

/** The formats the client accepts, best first. Without an Accept header, all of them. */
export const negotiate = (accept: string | undefined): Format[] => {
  if (!accept?.trim()) return [...FORMATS];
  const ranges = accept.split(",").map((part) => {
    const [type = "", ...params] = part.split(";").map((x) => x.trim().toLowerCase());
    const q = params.find((x) => x.startsWith("q="));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    return { type, q: weight >= 0 && weight <= 1 ? weight : 0 };
  });
  // sort is stable, so equal weights keep the server's order.
  return FORMATS.map((format) => ({ format, q: weightOf(format, ranges) }))
    .filter(({ q }) => q > 0)
    .sort((a, b) => b.q - a.q)
    .map(({ format }) => format);
};

/**
 * Reads `expo-expect-signature`, an Expo SFV dictionary such as `sig, keyid="main", alg="rsa-v1_5-sha256"`.
 * Returns null when it is malformed.
 */
export const parseExpectSignature = (header: string): { keyId?: string; alg?: string } | null => {
  const member = /\s*([a-z*][a-z0-9_.*-]*)(?:=(?:"((?:[^"\\]|\\["\\])*)"|([^\s",;]+)))?\s*(,|$)/y;
  const values = new Map<string, string | undefined>();
  for (;;) {
    const match = member.exec(header);
    if (!match) return null;
    values.set(match[1]!, match[2]?.replace(/\\(["\\])/g, "$1"));
    if (match[4] === "") break;
  }
  const keyId = values.get("keyid");
  const alg = values.get("alg");
  return { ...(keyId === undefined ? {} : { keyId }), ...(alg === undefined ? {} : { alg }) };
};

/** The `expo-signature` value. The key ID and the base64 signature are validated and need no escaping. */
export const signatureHeader = (signature: { keyId: string; sig: string }) =>
  `sig="${signature.sig}", keyid="${signature.keyId}", alg="${SIGNATURE_ALGORITHM}"`;

/** Headers of every answer to an update request, also when there is no update. */
export const updateHeaders = (channel: string) => ({
  "expo-protocol-version": "1",
  "expo-sfv-version": "0",
  // Clients that change channel ignore what they stored from another one. The embedded update always passes.
  "expo-manifest-filters": `channel="${channel}"`,
  "cache-control": "private, max-age=0",
});

/** Wraps the manifest in a multipart/mixed body, with its signature as a part header. */
export const multipart = (manifest: string, signature: string | undefined) => {
  const boundary = token("pulso-");
  const lines = [
    `--${boundary}`,
    'content-disposition: form-data; name="manifest"',
    "content-type: application/json; charset=utf-8",
    ...(signature === undefined ? [] : [`expo-signature: ${signature}`]),
    "",
    manifest,
    `--${boundary}--`,
    "",
  ];
  return { contentType: `multipart/mixed; boundary=${boundary}`, body: lines.join("\r\n") };
};
