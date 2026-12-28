// Code signing certificates of OTA updates. The server only holds public certificates, to refuse an update that the
// installed apps would reject.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect and Web Crypto cannot read X.509 certificates.
import { verify, X509Certificate } from "node:crypto";

/** Extended key usage that expo-updates requires. */
const CODE_SIGNING = "1.3.6.1.5.5.7.3.3";
const MIN_RSA_BITS = 2_048;

/** Reads a PEM certificate, or returns why expo-updates would not accept it. */
export const readCertificate = (pem: string, now: number): X509Certificate | string => {
  if (pem.includes("PRIVATE KEY")) return "This file holds a private key. Send only the certificate";
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    return "A PEM certificate is required";
  }
  const key = certificate.publicKey;
  if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_BITS)
    return `The certificate needs an RSA key of at least ${MIN_RSA_BITS} bits`;
  if (!certificate.keyUsage?.includes(CODE_SIGNING)) return "The certificate is not valid for code signing";
  return validityProblem(certificate, now) ?? certificate;
};

/** Apps reject every update signed with a certificate outside its validity period. */
export const validityProblem = (certificate: X509Certificate, now: number): string | null => {
  if (now < Date.parse(certificate.validFrom)) return "The certificate is not valid yet";
  if (now > Date.parse(certificate.validTo)) return "The certificate has expired";
  return null;
};

export const samePublicKey = (a: X509Certificate, b: X509Certificate) => a.publicKey.equals(b.publicKey);

/** RSA PKCS#1 v1.5 with SHA-256 over the manifest's UTF-8 bytes, as the apps check it. */
export const signatureMatches = (certificate: X509Certificate, manifest: string, sig: string) =>
  verify("sha256", Buffer.from(manifest, "utf8"), certificate.publicKey, Buffer.from(sig, "base64"));
