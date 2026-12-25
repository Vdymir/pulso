// Lifecycle autocapture: `app_installed`, `app_updated`, `app_opened` and `app_backgrounded`.
import type { ClientCore } from "./core.js";
import { reservedProps } from "./sanitize.js";
import type { Props } from "./types.js";
import { isRecord } from "./util.js";

export const createAppLifecycle = (core: ClientCore, requested: boolean, trackAuto: (name: string, props?: Props) => void) => {
  const { options, state, ctx, writer, keys } = core;
  // An app lifecycle exists only where the app passes React Native's AppState: never on the web.
  const enabled = requested && options.appState !== undefined;
  let started = false;
  let opened = false;
  let inBackground = false;
  const appOpened = () => {
    trackAuto("app_opened", { fromBackground: opened });
    opened = true;
  };
  /** Compare the stored version and build with the current ones, then store the current ones. */
  const detectInstall = (stored: unknown, hadState: boolean) => {
    const version = ctx.appVersion;
    if (!version) return;
    const build = ctx.buildNumber ?? null;
    if (isRecord(stored) && typeof stored.version === "string") {
      const previousBuild = typeof stored.build === "string" ? stored.build : null;
      if (stored.version !== version || previousBuild !== build) {
        trackAuto("app_updated", reservedProps({ version, build, previousVersion: stored.version, previousBuild }));
      }
    } else if (!hadState) trackAuto("app_installed", reservedProps({ version, build }));
    void writer.json(keys.version, () => ({ version, build }));
  };
  /** Once per launch, after the storage is read: install or update first, then the cold `app_opened`. */
  const startLifecycle = (storedVersion: unknown, hadState: boolean | null) => {
    if (!enabled || started || state.closed) return;
    started = true;
    if (hadState !== null) detectInstall(storedVersion, hadState);
    if (options.appState?.currentState === "background") inBackground = true;
    if (!inBackground) appOpened();
  };

  return {
    enabled,
    start: startLifecycle,
    foreground: () => {
      if (!enabled || !inBackground) return;
      inBackground = false;
      if (started) appOpened();
    },
    background: () => {
      if (!enabled || inBackground) return;
      inBackground = true;
      if (opened) trackAuto("app_backgrounded");
    },
  };
};
