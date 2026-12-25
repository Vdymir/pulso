import { readEnabled, readFlag } from "./flags.js";
import { PulsoDisabledError } from "./transport.js";
import type { Flags, FlagValue, PulsoClient, PulsoOptions, RequestSpan, Span, SurveyOutcomeStatus } from "./types.js";
import { noop } from "./util.js";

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

const rejectDisabled = () => Promise.reject(new PulsoDisabledError());
const ignored = (): Promise<SurveyOutcomeStatus> => Promise.resolve("ignored");

/** Inert client with the same API: flags are the defaults, with no network, storage or handlers. */
export const createDisabledClient = <F extends Flags>(defaults: Flags): PulsoClient<F> => {
  const span: Span = { end: () => 0, traceId: "", spanId: "", traceparent: "", child: () => span };
  const request: RequestSpan = { ...span, headers: {}, end: () => 0 };
  return {
    enabled: false,
    ready: Promise.resolve(),
    getFlag: ((key: string, fallback?: FlagValue) => readFlag(defaults, defaults, key, fallback)) as PulsoClient<F>["getFlag"],
    isEnabled: (key, fallback) => readEnabled(defaults, defaults, key, fallback),
    getAssignment: () => undefined,
    getFlags: () => defaults,
    subscribe: () => noop,
    refreshFlags: () => Promise.resolve(),
    identify: () => Promise.resolve(),
    reset: () => Promise.resolve(),
    getAnonymousId: () => null,
    getSessionId: () => "",
    linkRevenueCat: noop,
    track: noop,
    trackCampaign: noop,
    screenDuration: noop,
    screen: noop,
    setSuperProperties: noop,
    getConsent: () => ({ analytics: false, crashes: false, performance: false }),
    onConsentChange: () => noop,
    setConsent: noop,
    setAnalytics: noop,
    captureNativeCrash: noop,
    captureException: noop,
    captureMessage: noop,
    addBreadcrumb: noop,
    setErrorReporting: noop,
    getRecentErrors: () => [],
    startSpan: () => span,
    beginSpan: () => span,
    startScreenLoad: () => span,
    startRequest: () => request,
    measure: async (_name, fn) => fn(),
    markAppReady: noop,
    recordMetric: noop,
    sendFeedback: rejectDisabled,
    requestFeature: rejectDisabled,
    reportBug: rejectDisabled,
    pendingFeedback: () => 0,
    surveys: () => Promise.resolve([]),
    onSurvey: () => noop,
    surveyShown: ignored,
    dismissSurvey: ignored,
    completeSurvey: ignored,
    pendingSurveyResponses: () => 0,
    flush: () => Promise.resolve(),
    close: noop,
  };
};
