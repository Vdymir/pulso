import type { Flags, PulsoOptions } from "./types.js";

/** The name a screen is recorded with, or null when the app excludes it. */
export const screenRoute = (options: Pick<PulsoOptions<Flags>, "excludeScreens" | "normalizeScreen">, name: string) => {
  if (options.excludeScreens?.includes(name)) return null;
  try {
    const route = options.normalizeScreen
      ? options.normalizeScreen(name)
      : name.split(/[?#]/)[0]!.replace(/(^|\/)(?:\d+|[a-f\d-]{32,36})(?=\/|$)/gi, "$1[id]");
    return route && !options.excludeScreens?.includes(route) ? route : null;
  } catch {
    return null;
  }
};
