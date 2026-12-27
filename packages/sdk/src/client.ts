import { createClient } from "./compose.js";
import { analytics } from "./modules/analytics.js";
import { errors } from "./modules/errors.js";
import { feedback } from "./modules/feedback.js";
import { flags } from "./modules/flags.js";
import { performance } from "./modules/performance.js";
import type { Flags, PulsoClient, PulsoOptions, RegisteredFlags } from "./types.js";

/**
 * Create a Pulso client with every module, without blocking startup.
 * Flags use defaults first, then cached values and a background network refresh.
 * Analytics, sessions, performance and errors share a persistent batch queue.
 * Failed deliveries retry with exponential backoff.
 * Global handlers capture unhandled errors on the web, React Native and Node.js.
 * Invalid configuration returns a disabled client with the same API.
 *
 * To bundle only what the app uses, see `createClient` in `@vdymirlabs/pulso/modules`.
 */
export function createPulso<F extends Flags = RegisteredFlags>(options: PulsoOptions<F>): PulsoClient<F> {
  // The options already hold those of every module, so the modules take none.
  const modules = [
    analytics(),
    errors(),
    performance(),
    flags<F>({ ...(options.defaults ? { defaults: options.defaults } : {}) }),
    feedback(),
  ] as const;
  return createClient({ ...(options as PulsoOptions<Flags>), modules } as Parameters<
    typeof createClient<typeof modules>
  >[0]) as PulsoClient<F>;
}
