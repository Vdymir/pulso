import type { Flags, PulsoOptions } from "./types.js";

export const disabledReason = (o: PulsoOptions<Flags>): string | null => {
  if (o.enabled === false) return "enabled: false";
  if (!o.endpoint?.trim()) return "missing endpoint";
  const key = o.publicKey?.trim();
  if (!key) return "missing publicKey";
  const secret = secretPrefix(key);
  if (secret) return `publicKey contains a secret (${secret}…). Use the app's public key (pk_…) instead`;
  return null;
};

/**
 * Credentials that must never ship inside an app: API tokens, the RevenueCat webhook authorization and
 * secret keys. Anything bundled into a client can be extracted by its users.
 */
const SECRET_PREFIXES = ["sk_", "pat_", "rcw_", "Bearer "];
export const secretPrefix = (key: string | null | undefined) => SECRET_PREFIXES.find((prefix) => key?.trim().startsWith(prefix));
