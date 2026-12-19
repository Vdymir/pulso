import { createPulso } from "./client.js";
import type { PulsoClient, PulsoOptions, Props } from "./types.js";
export { createPulso };

export function createTypedPulso<E extends Record<string, Props>>(options: PulsoOptions): Omit<PulsoClient, "track"> & {
  track: <K extends keyof E & string>(name: K, props: E[K]) => void;
} {
  return createPulso(options);
}
export { installGlobalHandlers } from "./handlers.js";
export { normalizeUrl } from "./perf.js";
export { memoryStorage } from "./storage.js";
export { PulsoClosedError, PulsoDisabledError } from "./transport.js";
export type * from "./types.js";
