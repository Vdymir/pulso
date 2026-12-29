import type { Campaign } from "./campaign.js";
import type { Deployment, EventContext } from "./deployment.js";
export type { Deployment, EventContext };

// ───────────────────────── Flags ─────────────────────────

export type FlagValue = boolean | string | number;
export type Flags = Record<string, FlagValue>;

/**
 * Extend this interface once to type `getFlag` and `useFlag` throughout the app.
 *
 * @example
 * declare module "@vdymirlabs/pulso" {
 *   interface Register {
 *     flags: { "new-paywall": "control" | "v2"; "max-upload-mb": number };
 *   }
 * }
 */
// Apps extend this interface through declaration merging.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- it is empty so that apps can add their flags
export interface Register {}

export type RegisteredFlags = Register extends { flags: infer F extends Flags } ? F : Flags;

/** `false` → boolean, `"a"` → string, `3` → number. */
export type Widen<T extends FlagValue> = T extends boolean
  ? boolean
  : T extends string
    ? string
    : T extends number
      ? number
      : never;

export interface GetFlag<F extends Flags> {
  <K extends Extract<keyof F, string>>(key: K): string extends keyof F ? FlagValue | undefined : F[K];
  <K extends Extract<keyof F, string>, T extends FlagValue>(key: K, fallback: T): Widen<T>;
}

// ───────────────────────── Storage / plataforma ─────────────────────────

/** Compatible with browser localStorage and React Native AsyncStorage. */
export interface StorageAdapter {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem?(key: string): void | Promise<void>;
}

/** React Native AppState subset used to track mobile sessions. */
export interface AppStateLike {
  currentState?: string | null;
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void } | undefined;
}

export interface AppInfo {
  /** User-visible version, for example nativeApplicationVersion from expo-application. */
  version?: string | null;
  /** Detected automatically when omitted. Common values include ios, android, web and node. */
  platform?: string | null;
  buildNumber?: string | null;
  /** expo-updates */
  updateId?: string | null;
  runtimeVersion?: string | null;
  channel?: string | null;
}

/** A launch as the native module saw it. Without `processAgeMs`, `app.start` counts from the creation of the client. */
export interface AppLaunch {
  /** Milliseconds since the process started. Left out when unknown or when iOS prewarmed the process. */
  processAgeMs?: number;
  /** The system started the app in the background, so there is no `app.start` to record. */
  background?: boolean;
}

// ───────────────────────── Events (wire format) ─────────────────────────

export type Props = Record<string, unknown>;
export type Attrs = Record<string, string | number | boolean>;

export interface Breadcrumb {
  ts: number;
  category: string;
  message: string;
  data?: Props;
}

interface BaseEvent {
  /** Unique event ID used to deduplicate retries. */
  id: string;
  ts: number;
  sessionId?: string;
  userId?: string;
  anonymousId?: string;
  ctx?: EventContext;
}

export interface TrackEvent extends BaseEvent {
  kind: "track";
  name: string;
  props?: Props;
}
export interface ScreenEvent extends BaseEvent {
  kind: "screen";
  name: string;
  props?: Props;
}
export interface SessionStartEvent extends BaseEvent {
  kind: "session_start";
}
export interface SessionEndEvent extends BaseEvent {
  kind: "session_end";
  durationMs: number;
}
export interface PerfEvent extends BaseEvent {
  kind: "perf";
  name: string;
  value: number;
  unit: "ms" | "score" | "bytes" | "count";
  attrs?: Attrs;
  /** W3C trace context: present when the measurement is a span. */
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  status?: SpanStatus;
  /** Whether the request got a `traceparent`. */
  propagated?: boolean;
}
export interface ErrorEvent extends BaseEvent {
  kind: "error";
  type: string;
  message: string;
  stack?: string;
  fatal: boolean;
  handled: boolean;
  tags?: Record<string, string>;
  extra?: Props;
  fingerprint?: string;
  breadcrumbs?: Breadcrumb[];
}
export interface IdentifyEvent extends BaseEvent {
  kind: "identify";
  traits?: Props;
}
/** Links a Pulso identity to an external provider such as RevenueCat. */
export interface AliasEvent extends BaseEvent {
  kind: "alias";
  provider: "revenuecat";
  externalId: string;
}

export type PulsoEvent =
  TrackEvent | ScreenEvent | SessionStartEvent | SessionEndEvent | PerfEvent | ErrorEvent | IdentifyEvent | AliasEvent;

export type EventKind = PulsoEvent["kind"];

// ───────────────────────── Opciones ─────────────────────────

export interface CaptureOptions {
  fatal?: boolean;
  /** Set to false for unhandled errors captured by a global handler. */
  handled?: boolean;
  tags?: Record<string, string>;
  extra?: Props;
  /** Group errors with this fingerprint into a single issue. */
  fingerprint?: string;
}

export interface PerformanceOptions {
  /** Collect browser Web Vitals (LCP, FCP, CLS, INP and TTFB). Defaults to true. */
  webVitals?: boolean;
  /** Measure application fetch requests, excluding SDK traffic. Defaults to false. */
  instrumentFetch?: boolean;
  /** Fraction of performance samples to send, from 0 to 1. Defaults to 1. Spans are sampled per trace. */
  sampleRate?: number;
  /**
   * Origins that receive a W3C `traceparent` header from `startRequest` and `instrumentFetch`, such as
   * `"https://api.example.com"` (exact origin) or a RegExp tested against the origin. Empty by default:
   * no request carries trace headers unless its origin is listed and performance consent is granted.
   */
  tracePropagationTargets?: (string | RegExp)[];
}

/**
 * Autocapture switches. Every event follows analytics consent, sampling, `beforeSend` and sessions like a manual one.
 */
export interface AutocaptureOptions {
  /**
   * Browsers only: a `screen` event named after `location.pathname` on load, `pushState`, `replaceState` and
   * `popstate` when the path changes. Numeric, UUID, long hexadecimal and email-like segments become `:id`, then
   * `excludeScreens` and `normalizeScreen` apply. Query and hash are never sent.
   */
  screens?: boolean;
  /**
   * React Native with the `appState` option only: `app_installed`, `app_updated`, `app_opened` and
   * `app_backgrounded` events. Needs `app.version` for install and update detection.
   */
  lifecycle?: boolean;
  /**
   * Browsers only: an `element_clicked` event for links, buttons, `[role=button]` and `[data-pulso]` elements with
   * only `tag`, `name` (the `data-pulso` value), `id` and `route`. Clicks inside `[data-pulso-ignore]` are skipped.
   */
  clicks?: boolean;
}

export interface PulsoOptions<F extends Flags = RegisteredFlags> {
  /** Public key (pk_…). A missing or secret key disables the client. */
  publicKey?: string | null;
  /** Pulso server URL. A missing URL disables the client. */
  endpoint?: string | null;
  /** Set to false to disable the client in tests or local builds. */
  enabled?: boolean;
  app?: AppInfo;
  /** The release, deployment and environment of this copy of the app. */
  deployment?: Deployment | null;
  user?: { id?: string | null };
  /** Device model and OS. Avoid personal data. */
  device?: Props;
  /**
   * `nativeLaunch()` from `@vdymirlabs/pulso-native`, read right before creating the client, so `app.start` counts from
   * the start of the process. `createExpoPulso` does it for you when that package is installed. Ignored in browsers.
   */
  launch?: AppLaunch | null;
  storage?: StorageAdapter;
  fetch?: FetchLike;
  debug?: boolean;
  integrations?: readonly Integration[];
  compression?: boolean;
  connectivity?: (notify: (online: boolean) => void) => () => void;
  namespace?: string;
  redact?: boolean;

  // Flags
  defaults?: Partial<F>;
  /** Flag refresh interval in milliseconds. Defaults to five minutes. Zero disables polling. */
  refreshIntervalMs?: number;

  // Analytics and sessions
  /** Set to false to disable analytics, sessions and performance. */
  analytics?: boolean;
  excludeScreens?: readonly string[];
  normalizeScreen?: (name: string) => string | null;
  eventSampleRates?: Record<string, number>;
  consent?: Partial<Consent>;
  /** Inactivity threshold for a new session. Defaults to 30 minutes. */
  sessionTimeoutMs?: number;
  /** Pass React Native AppState to track foreground and background transitions. */
  appState?: AppStateLike;
  /** Set to false to avoid persisting an anonymous ID. */
  anonymousId?: boolean;
  /**
   * Record screens, app lifecycle and clicks without manual calls. Off by default. `true` turns on everything that
   * applies to the platform; an object turns on only the switches set to `true`. See {@link AutocaptureOptions}.
   */
  autocapture?: boolean | AutocaptureOptions;

  // Errores
  reportErrors?: boolean;
  captureUnhandled?: boolean;
  /** Fraction of nonfatal errors to send, from 0 to 1. Defaults to 1. */
  errorSampleRate?: number;
  /** Maximum number of nonfatal errors per minute per client. Defaults to 30. */
  maxErrorsPerMinute?: number;
  /** Error messages or regular expressions to ignore. */
  ignoreErrors?: (string | RegExp)[];
  maxBreadcrumbs?: number;

  // Rendimiento
  performance?: PerformanceOptions;

  /**
   * Filter events before they enter the queue. Return the original event,
   * a modified copy or null to drop it.
   */
  beforeSend?: (event: PulsoEvent) => PulsoEvent | null;
}

// ───────────────────────── Feedback ─────────────────────────

export type FeedbackKind = "bug" | "idea" | "other";

export interface FeedbackPayload {
  kind?: FeedbackKind;
  message: string;
  email?: string;
  metadata?: Props;
  /** A data URL (data:image/png;base64,…) or Base64 string. */
  screenshot?: string;
}

export type FeedbackResult = { queued: false; id: string } | { queued: true; id?: undefined };

// ───────────────────────── Surveys ─────────────────────────

export type SurveyQuestionType = "rating" | "nps" | "single" | "multiple" | "text";

/** One question of a headless survey. Show the questions in the order received. */
export interface SurveyQuestion {
  /** Stable ID that keys the answer in `completeSurvey`. */
  id: string;
  /** `rating`: 1 to 5 · `nps`: 0 to 10 · `single`: one choice · `multiple`: one or more choices · `text`: free text. */
  type: SurveyQuestionType;
  prompt: string;
  required: boolean;
  /** The choices of `single` and `multiple` questions. */
  choices?: string[];
  /** Labels for the ends of a `rating` or `nps` scale. */
  lowLabel?: string;
  highLabel?: string;
}

/** A survey this person may see. The app draws it with its own components. */
export interface Survey {
  id: string;
  name: string;
  /** Event that opens the survey through `onSurvey`, or null when the app may show it at any time. */
  trigger: string | null;
  questions: SurveyQuestion[];
}

/** `rating` and `nps`: a whole number · `single` and `text`: a string · `multiple`: a list of choices. */
export type SurveyAnswer = number | string | string[];
/** Answers keyed by question ID. Leave out optional questions the person skipped. */
export type SurveyAnswers = Record<string, SurveyAnswer>;

/**
 * What happened to a survey outcome: `sent` (the server stored it), `queued` (saved on the device and retried
 * until the server answers), `dropped` (the server refused it, for example invalid answers or a deleted survey) or
 * `ignored` (nothing recorded: no analytics consent, a disabled or closed client, or an empty survey ID).
 */
export type SurveyOutcomeStatus = "sent" | "queued" | "dropped" | "ignored";

// ───────────────────────── Client ─────────────────────────

/** A client with any flag registry, for helpers that accept every client. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- flag registries are invariant, so only any accepts every client
export type AnyPulsoClient = PulsoClient<any>;

export type Integration = (client: AnyPulsoClient) => void | (() => void) | Promise<void | (() => void)>;
export interface Consent {
  analytics: boolean;
  crashes: boolean;
  performance: boolean;
}

export type SpanStatus = "ok" | "error";

export interface Span {
  /** Record the measurement and return its duration in milliseconds. Only the first call records. */
  end(attrs?: Attrs, status?: SpanStatus): number;
  /** Trace this span belongs to: 32 lowercase hex characters, or "" on a disabled client. */
  readonly traceId: string;
  /** 16 lowercase hex characters, or "" on a disabled client. */
  readonly spanId: string;
  /** W3C `traceparent` header value for this span, or "" on a disabled client. */
  readonly traceparent: string;
  /** Start a span in the same trace whose parent is this span. */
  child(name: string, attrs?: Attrs): Span;
}

/** An outgoing HTTP request measured as an `http.request` span. */
export interface RequestSpan extends Omit<Span, "end"> {
  /**
   * Headers to add to the request: `traceparent` when the URL's origin is in `tracePropagationTargets` and
   * performance consent is granted, otherwise empty. Never contains anything else.
   */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * Record the request with its HTTP status (0 for a network failure) and return its duration.
   * Status 0 and 5xx mark the span as an error. Only the first call records.
   */
  end(status: number): number;
}

/** Parent of a new span: another span or a W3C `traceparent` header value. */
export type SpanParent = Span | string;

export interface PulsoClient<F extends Flags = RegisteredFlags> {
  readonly enabled: boolean;
  clearInspector?: () => void;
  inspect?: () => {
    session: string;
    user: string | null;
    version?: string;
    premium?: boolean;
    pending: number;
    sent: number;
    events: readonly PulsoEvent[];
    online: boolean;
  };
  simulateFlag?: (key: string, value?: FlagValue) => void;
  /** Resolves when the local cache is loaded, without waiting for the network. */
  readonly ready: Promise<void>;

  // Flags
  getFlag: GetFlag<F>;
  isEnabled: (key: Extract<keyof F, string>, fallback?: boolean) => boolean;
  getAssignment: (key: string) => FlagValue | undefined;
  getFlags: () => Readonly<Flags>;
  subscribe: (listener: () => void) => () => void;
  refreshFlags: () => Promise<void>;

  // Identidad
  /** Set the user ID and refresh flags. Pass null to sign out. */
  identify: (userId: string | null, traits?: Props) => Promise<void>;
  /** Sign out, rotate the anonymous ID and start a new session. */
  reset: () => Promise<void>;
  getAnonymousId: () => string | null;
  getSessionId: () => string;
  /**
   * Link the RevenueCat appUserID to this user for revenue attribution.
   * Optional when Purchases.logIn and identify use the same ID.
   */
  linkRevenueCat: (appUserId: string) => void;

  // Analítica
  track: (name: string, props?: Props) => void;
  /**
   * Record where this app open came from, for campaign attribution. Sends a `campaign_open` event with only the
   * allowed campaign fields; does nothing without analytics consent or when source, medium and campaign are missing.
   */
  trackCampaign: (campaign: Campaign) => void;
  screenDuration: (name: string, ms: number) => void;
  screen: (name: string, props?: Props) => void;
  /** Properties added to every track and screen event. */
  setSuperProperties: (props: Props) => void;
  getConsent: () => Consent;
  onConsentChange: (listener: (consent: Consent) => void) => () => void;
  setConsent: (changes: Partial<Consent>) => void;
  setAnalytics: (enabled: boolean) => void;

  // Errores
  /**
   * Record a crash, ANR or hang the operating system reported for an earlier process. It is never
   * attached to the current session. `version` and `build` name the build that produced it.
   */
  captureNativeCrash: (report: {
    type: string;
    ts: number;
    stack?: string;
    version?: string;
    build?: string;
    /** Defaults to "Native crash". */
    message?: string;
    /** Defaults to true. Hangs did not end the process and are not fatal. */
    fatal?: boolean;
  }) => void;
  captureException: (error: unknown, opts?: CaptureOptions) => void;
  captureMessage: (message: string, opts?: CaptureOptions) => void;
  addBreadcrumb: (crumb: Omit<Breadcrumb, "ts">) => void;
  setErrorReporting: (enabled: boolean) => void;
  getRecentErrors: () => { type: string; message: string; ts: number }[];

  // Rendimiento
  /** Start a span. Pass a parent span or `traceparent` to nest it; otherwise it starts a new trace. */
  startSpan: (name: string, attrs?: Attrs, parent?: SpanParent) => Span;
  /** Same as `startSpan`; the name every Pulso SDK shares. */
  beginSpan: (name: string, attrs?: Attrs, parent?: SpanParent) => Span;
  /** Start a `screen.load` span for a screen; end it when the screen shows its content. */
  startScreenLoad: (screen: string, parent?: SpanParent) => Span;
  /**
   * Start an `http.request` span for a request your code sends. Add `headers` to the request and call
   * `end(status)` when it finishes. The URL is reduced to host and route: no query, fragment or IDs.
   */
  startRequest: (method: string, url: string, parent?: SpanParent) => RequestSpan;
  measure: <T>(name: string, fn: () => T | Promise<T>, attrs?: Attrs) => Promise<T>;
  /** Record `app.start` in milliseconds once, when the app is ready. See `launch` for what it counts from. */
  markAppReady: (opts?: { startedAt?: number }) => void;
  recordMetric: (name: string, value: number, unit?: PerfEvent["unit"], attrs?: Attrs) => void;

  // Feedback
  sendFeedback: (payload: FeedbackPayload) => Promise<FeedbackResult>;
  requestFeature: (payload: Omit<FeedbackPayload, "kind" | "screenshot">) => Promise<FeedbackResult>;
  reportBug: (payload: Omit<FeedbackPayload, "kind">) => Promise<FeedbackResult>;
  pendingFeedback: () => number;

  // Surveys (need analytics consent)
  /**
   * Surveys this person may see now, without the ones completed or dismissed on this device. Cached in memory and
   * refreshed after `refreshIntervalMs` (five minutes by default). Empty without analytics consent.
   */
  surveys: () => Promise<Survey[]>;
  /**
   * Call `listener` with a survey right after `track` records its trigger event, at most once per survey and process.
   * Returns a function that removes the listener. Surveys without a trigger never fire; get them from `surveys()`.
   */
  onSurvey: (listener: (survey: Survey) => void) => () => void;
  /** Record that the app displayed the survey. It is still offered until completed or dismissed. */
  surveyShown: (surveyId: string) => Promise<SurveyOutcomeStatus>;
  /** Record that the person closed the survey without finishing. It is never offered again on this device. */
  dismissSurvey: (surveyId: string) => Promise<SurveyOutcomeStatus>;
  /** Record the answers, keyed by question ID. The survey is never offered again on this device. */
  completeSurvey: (surveyId: string, answers: SurveyAnswers) => Promise<SurveyOutcomeStatus>;
  /** Survey outcomes saved on the device that the server has not stored yet. */
  pendingSurveyResponses: () => number;

  /** Send pending events. Browser keepalive requests may outlive the page. */
  flush: (opts?: { keepalive?: boolean }) => Promise<void>;
  close: () => void;
}

/** The subset of `fetch` Pulso calls. Runtime-specific extras such as Bun's `fetch.preconnect` are not required. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
