// The analytics module: events, screens, campaigns and what it records on its own.
import { createAppLifecycle } from "../app-lifecycle.js";
import type { PulsoModule } from "../compose.js";
import { clipOptional, LIMITS } from "../sanitize.js";
import { createTracking } from "../tracking.js";
import type { AutocaptureOptions, PulsoClient, PulsoOptions } from "../types.js";
import { noop, runtimeGlobals } from "../util.js";

export type AnalyticsApi = Pick<
  PulsoClient,
  "track" | "trackCampaign" | "screen" | "setSuperProperties" | "setAnalytics" | "linkRevenueCat"
>;
export type AnalyticsOptions = Pick<PulsoOptions, "excludeScreens" | "normalizeScreen" | "eventSampleRates" | "autocapture">;

/** Events, screens and sessions. */
export const analytics = (options: AnalyticsOptions = {}): PulsoModule<"analytics", AnalyticsApi> => ({
  name: "analytics",
  consents: ["analytics"],
  options,
  inert: () => ({
    track: noop,
    trackCampaign: noop,
    screen: noop,
    setSuperProperties: noop,
    setAnalytics: noop,
    linkRevenueCat: noop,
  }),
  setup: (host) => {
    const { options: merged, state, cleanups, keys, emit, base, log } = host.core;
    const { autocapture } = merged;
    const autocaptures = (key: keyof AutocaptureOptions) =>
      autocapture === true || (typeof autocapture === "object" && autocapture?.[key] === true);
    const tracking = createTracking(host.core, (name) => host.onTrack(name));
    const lifecycle = createAppLifecycle(host.core, autocaptures("lifecycle"), tracking.trackAuto);
    let storedVersion: unknown = null;

    const watch = () => {
      const screens = autocaptures("screens");
      const clicks = autocaptures("clicks");
      if ((!screens && !clicks) || !runtimeGlobals().document) return;
      void import("../autocapture.js")
        .then(({ clickProps, normalizePath, watchClicks, watchLocation }) => {
          if (state.closed) return;
          if (screens) cleanups.push(watchLocation((path) => tracking.autoScreen(normalizePath(path))));
          if (clicks) {
            const route = () => {
              const path: unknown = runtimeGlobals().location?.pathname;
              return typeof path === "string" ? tracking.routeOf(normalizePath(path)) : null;
            };
            cleanups.push(watchClicks((element) => tracking.trackAuto("element_clicked", clickProps(element, route()))));
          }
        })
        .catch((e) => log("autocapture unavailable", e));
    };

    return {
      // `setAnalytics` is the client's: other modules act on that consent too.
      api: {
        track: tracking.track,
        trackCampaign: tracking.trackCampaign,
        screen: tracking.screen,
        setSuperProperties: (props) => {
          state.superProps = { ...state.superProps, ...props };
        },
        linkRevenueCat: (appUserId) => {
          const id = clipOptional(appUserId, LIMITS.userId);
          if (id) emit({ ...base(), kind: "alias", provider: "revenuecat", externalId: id });
        },
      } as AnalyticsApi,
      ...(lifecycle.enabled
        ? {
            cache: {
              key: keys.version,
              load: (value: unknown) => {
                storedVersion = value;
              },
            },
          }
        : {}),
      start: (hadState) => lifecycle.start(storedVersion, hadState),
      attach: watch,
      foreground: lifecycle.foreground,
      background: lifecycle.background,
    };
  },
});
