import { createPulso } from "./client.js";
import type { PulsoClient, PulsoOptions, Props } from "./types.js";
export { createPulso };

export function forEnvironment<T extends Record<string, string>>(
  environment: keyof T & string,
  keys: T,
  options: Omit<PulsoOptions, "publicKey">,
) {
  if (new Set(Object.values(keys)).size !== Object.keys(keys).length) throw new Error("Use a different key for each environment");
  return createPulso({ ...options, publicKey: keys[environment] ?? null, namespace: environment });
}

export function createTypedPulso<E extends Record<string, Props>>(
  options: PulsoOptions,
): Omit<PulsoClient, "track"> & {
  track: <K extends keyof E & string>(name: K, props: E[K]) => void;
} {
  return createPulso(options);
}
export { installGlobalHandlers } from "./handlers.js";
export { normalizeUrl } from "./url.js";
export { campaignFromUrl, cleanCampaign, CAMPAIGN_EVENT } from "./campaign.js";
export type { Campaign } from "./campaign.js";
export { memoryStorage, mmkvStorage } from "./storage.js";
export { PulsoClosedError, PulsoDisabledError } from "./transport.js";
export type * from "./types.js";
