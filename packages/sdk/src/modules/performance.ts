// The performance module: app start, screen loads, requests, Web Vitals and custom spans.
import type { PulsoModule } from "../compose.js";
import { clip, LIMITS } from "../sanitize.js";
import { screenRoute } from "../routes.js";
import { createTracing } from "../tracing.js";
import type { PerformanceOptions, PulsoClient, PulsoOptions, RequestSpan, Span } from "../types.js";
import { noop } from "../util.js";

export type PerformanceApi = Pick<
  PulsoClient,
  | "startSpan"
  | "beginSpan"
  | "startScreenLoad"
  | "startRequest"
  | "measure"
  | "markAppReady"
  | "recordMetric"
  | "screenDuration"
  | "setAnalytics"
>;
export interface PerformanceModuleOptions
  extends PerformanceOptions, Pick<PulsoOptions, "launch" | "excludeScreens" | "normalizeScreen"> {}

/** App start, screen loads, requests and Web Vitals. They need analytics and performance consent. */
export const performance = ({ launch, excludeScreens, normalizeScreen, ...options }: PerformanceModuleOptions = {}): PulsoModule<
  "performance",
  PerformanceApi
> => ({
  name: "performance",
  consents: ["performance", "analytics"],
  options: {
    ...(Object.keys(options).length > 0 ? { performance: options } : {}),
    ...(launch !== undefined ? { launch } : {}),
    ...(excludeScreens ? { excludeScreens } : {}),
    ...(normalizeScreen ? { normalizeScreen } : {}),
  },
  inert: () => {
    const span: Span = { end: () => 0, traceId: "", spanId: "", traceparent: "", child: () => span };
    const request: RequestSpan = { ...span, headers: {}, end: () => 0 };
    return {
      startSpan: () => span,
      beginSpan: () => span,
      startScreenLoad: () => span,
      startRequest: () => request,
      measure: async (_name, fn) => fn(),
      markAppReady: noop,
      recordMetric: noop,
      screenDuration: noop,
      setAnalytics: noop,
    };
  },
  setup: ({ core }) => {
    const tracing = createTracing(core);
    return {
      api: {
        startSpan: tracing.startSpan,
        beginSpan: tracing.startSpan,
        startScreenLoad: (screen, parent) => {
          const route = screenRoute(core.options, screen);
          return tracing.makeSpan(
            "screen.load",
            route ? { screen: clip(route, LIMITS.name) } : undefined,
            parent,
            route !== null,
          );
        },
        startRequest: tracing.startRequest,
        measure: tracing.measure,
        markAppReady: tracing.markAppReady,
        recordMetric: tracing.recordMetric,
        screenDuration: (name, ms) => {
          const route = screenRoute(core.options, name);
          if (route && ms > 0) tracing.recordMetric("screen.duration", ms, "ms", { screen: route });
        },
      } as PerformanceApi,
      attach: tracing.instrument,
    };
  },
});
