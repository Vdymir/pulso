// The flags module: remote values with a cache, and what it answers before the first request.
import type { PulsoModule } from "../compose.js";
import { createFlagStore, type FlagContext, readEnabled, readFlag } from "../flags.js";
import type { Flags, FlagValue, PulsoClient, PulsoOptions, RegisteredFlags } from "../types.js";
import { noop, unref } from "../util.js";

export type FlagsApi<F extends Flags = RegisteredFlags> = Pick<
  PulsoClient<F>,
  "getFlag" | "isEnabled" | "getAssignment" | "getFlags" | "subscribe" | "refreshFlags" | "simulateFlag"
>;
export type FlagsOptions<F extends Flags = RegisteredFlags> = Pick<PulsoOptions<F>, "defaults" | "refreshIntervalMs">;

/** Feature flags: defaults first, then cached values, then the server's. */
export const flags = <F extends Flags = RegisteredFlags>(options: FlagsOptions<F> = {}): PulsoModule<"flags", FlagsApi<F>> => {
  const defaults = { ...options.defaults } as Flags;
  return {
    name: "flags",
    consents: [],
    options: options as FlagsOptions<Flags>,
    inert: () => ({
      getFlag: ((key: string, fallback?: FlagValue) => readFlag(defaults, defaults, key, fallback)) as PulsoClient<F>["getFlag"],
      isEnabled: (key, fallback) => readEnabled(defaults, defaults, key, fallback),
      getAssignment: () => undefined,
      getFlags: () => defaults,
      subscribe: () => noop,
      refreshFlags: () => Promise.resolve(),
    }),
    setup: ({ core, ready }) => {
      const { options: merged, state, ctx, transport, writer, keys, cleanups, log } = core;
      const context = (): FlagContext => {
        const c: FlagContext = {};
        if (state.userId) c.userId = state.userId;
        if (state.anonymousId) c.anonymousId = state.anonymousId;
        for (const [k, v] of Object.entries(ctx)) if (v) c[k] = v;
        return c;
      };
      const isClosed = () => state.closed;
      const store = createFlagStore({ defaults, transport, writer, key: keys.flags, context, ready, isClosed, log });
      const interval = merged.refreshIntervalMs ?? 5 * 60_000;
      if (interval > 0) {
        const timer = unref(setInterval(() => void store.refresh(), interval));
        cleanups.push(() => clearInterval(timer));
      }
      return {
        api: {
          getFlag: ((key: string, fallback?: FlagValue) =>
            readFlag(store.get(), defaults, key, fallback)) as PulsoClient<F>["getFlag"],
          isEnabled: (key, fallback) => readEnabled(store.get(), defaults, key, fallback),
          getAssignment: store.assigned,
          getFlags: () => store.get(),
          subscribe: (listener) => store.subscribe(listener),
          refreshFlags: () => store.refresh(),
          ...(merged.debug ? { simulateFlag: (key: string, value?: FlagValue) => store.simulate(key, value) } : {}),
        },
        cache: { key: keys.flags, load: (cached) => store.load(cached) },
        refresh: store.refresh,
        identity: () => store.resetEtag(),
        close: store.clearListeners,
      };
    },
  };
};
