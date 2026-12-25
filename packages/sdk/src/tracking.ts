// Product analytics: events, campaigns and screens, both the ones the app sends and the automatic ones.
import { CAMPAIGN_EVENT, cleanCampaign } from "./campaign.js";
import type { ClientCore } from "./core.js";
import { clip, LIMITS, safeRecord } from "./sanitize.js";
import type { Flags, Props, PulsoClient } from "./types.js";

export const createTracking = (core: ClientCore, triggerSurveys: (name: string) => void) => {
  const { options, state, sessions, breadcrumbs, emit, base } = core;
  /** Reserved autocapture events carry only their own props: never super properties or URLs. */
  const trackAuto = (name: string, props: Props = {}) => {
    const rate = options.eventSampleRates?.[name];
    if (typeof rate === "number" && Math.random() >= rate) return;
    if (!state.analytics || state.closed) return;
    sessions.touch();
    emit({ ...base(), kind: "track", name, ...(Object.keys(props).length > 0 ? { props } : {}) });
    breadcrumbs.add("track", name);
    triggerSurveys(name);
  };

  const routeOf = (name: string) => {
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
  let lastScreen: string | null = null;
  const sendScreen = (route: string, props?: Props) => {
    const name = clip(route, LIMITS.name);
    lastScreen = name;
    sessions.touch();
    const safe = safeRecord({ ...state.superProps, ...props });
    emit({ ...base(), kind: "screen", name, ...(safe ? { props: safe } : {}) });
    breadcrumbs.add("navigation", route);
  };
  /** An automatic screen, skipped when it repeats the previous screen name. */
  const autoScreen = (path: string) => {
    if (!state.analytics || state.closed) return;
    const route = routeOf(path);
    if (route && clip(route, LIMITS.name) !== lastScreen) sendScreen(route);
  };
  const methods: Pick<PulsoClient<Flags>, "track" | "trackCampaign" | "screen"> = {
    track: (name, props) => {
      const rate = options.eventSampleRates?.[name];
      if (typeof rate === "number" && Math.random() >= rate) return;
      if (!state.analytics || state.closed) return;
      sessions.touch();
      const safe = safeRecord({ ...state.superProps, ...props });
      const event = clip(name, LIMITS.name);
      emit({ ...base(), kind: "track", name: event, ...(safe ? { props: safe } : {}) });
      breadcrumbs.add("track", name);
      triggerSurveys(event);
    },
    trackCampaign: (campaign) => {
      if (!state.analytics || state.closed) return;
      const props = cleanCampaign(campaign);
      if (!props) return;
      sessions.touch();
      // Only the campaign fields: no super properties, URL or referrer.
      emit({ ...base(), kind: "track", name: CAMPAIGN_EVENT, props });
      breadcrumbs.add("track", CAMPAIGN_EVENT);
      triggerSurveys(CAMPAIGN_EVENT);
    },
    screen: (name, props) => {
      if (!state.analytics || state.closed) return;
      const route = routeOf(name);
      if (route) sendScreen(route, props);
    },
  };

  return { ...methods, trackAuto, routeOf, autoScreen };
};
