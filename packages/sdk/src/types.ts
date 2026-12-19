// ───────────────────────── Flags ─────────────────────────

export type FlagValue = boolean | string | number;
export type Flags = Record<string, FlagValue>;

/**
 * Registro de tipos de la app. Decláralo una vez para tipar `getFlag` / `useFlag`:
 *
 * @example
 * declare module "@pulso/sdk" {
 *   interface Register {
 *     flags: { "new-paywall": boolean; "max-upload-mb": number };
 *   }
 * }
 */
// biome-ignore lint/suspicious/noEmptyInterface: se amplía con declaration merging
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

/** Compatible con localStorage (web) y AsyncStorage (React Native). */
export interface StorageAdapter {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem?(key: string): void | Promise<void>;
}

/** Subconjunto de `AppState` de React Native: pásalo para medir sesiones en móvil. */
export interface AppStateLike {
  currentState?: string | null;
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void } | undefined;
}

export interface AppInfo {
  /** Versión visible (p. ej. expo-application `nativeApplicationVersion`). */
  version?: string | null;
  /** "ios" | "android" | "web" | "node"… Si falta se detecta. */
  platform?: string | null;
  buildNumber?: string | null;
  /** expo-updates */
  updateId?: string | null;
  runtimeVersion?: string | null;
  channel?: string | null;
}

// ───────────────────────── Eventos (formato de red) ─────────────────────────

export type Props = Record<string, unknown>;
export type Attrs = Record<string, string | number | boolean>;

export interface Breadcrumb {
  ts: number;
  category: string;
  message: string;
  data?: Props;
}

export interface EventContext {
  appVersion?: string;
  platform?: string;
  buildNumber?: string;
  updateId?: string;
  runtimeVersion?: string;
  channel?: string;
}

interface BaseEvent {
  /** Único: el servidor descarta reintentos con el mismo id. */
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
/** Une la identidad de Pulso con la de un proveedor externo (RevenueCat). */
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
  /** `false` para errores que llegaron a un handler global (no controlados). */
  handled?: boolean;
  tags?: Record<string, string>;
  extra?: Props;
  /** Agrupa los errores con el mismo fingerprint en una sola incidencia. */
  fingerprint?: string;
}

export interface PerformanceOptions {
  /** Web Vitals (LCP, FCP, CLS, INP, TTFB) en navegador. Por defecto true. */
  webVitals?: boolean;
  /** Mide las llamadas `fetch` de la app (no las del SDK). Por defecto false. */
  instrumentFetch?: boolean;
  /** Fracción [0-1] de métricas de rendimiento que se envían. Por defecto 1. */
  sampleRate?: number;
}

export interface PulsoOptions<F extends Flags = RegisteredFlags> {
  /** Clave pública `pk_…`. Sin ella (o con una `sk_…`) el cliente queda desactivado. */
  publicKey?: string | null;
  /** URL del servidor de Pulso. Sin ella el cliente queda desactivado. */
  endpoint?: string | null;
  /** `false` desactiva el cliente (tests, builds locales). */
  enabled?: boolean;
  app?: AppInfo;
  user?: { id?: string | null };
  /** Modelo, SO… Evita datos personales. */
  device?: Props;
  storage?: StorageAdapter;
  fetch?: typeof fetch;
  debug?: boolean;
  integrations?: readonly Integration[];
  compression?: boolean;
  connectivity?: (notify: (online: boolean) => void) => () => void;
  namespace?: string;
  redact?: boolean;

  // Flags
  defaults?: Partial<F>;
  /** Intervalo de refresco de flags en ms (0 = nunca). Por defecto 5 min. */
  refreshIntervalMs?: number;

  // Analítica y sesiones
  /** `false` no envía eventos de analítica, sesiones ni rendimiento (consentimiento). */
  analytics?: boolean;
  excludeScreens?: readonly string[];
  normalizeScreen?: (name: string) => string | null;
  eventSampleRates?: Record<string, number>;
  consent?: Partial<Consent>;
  /** Inactividad tras la que empieza otra sesión. Por defecto 30 min. */
  sessionTimeoutMs?: number;
  /** React Native: pasa `AppState` para cerrar/abrir sesiones al ir a segundo plano. */
  appState?: AppStateLike;
  /** `false` no crea el id anónimo persistido. */
  anonymousId?: boolean;

  // Errores
  reportErrors?: boolean;
  captureUnhandled?: boolean;
  /** Fracción [0-1] de errores no fatales que se envían. Por defecto 1. */
  errorSampleRate?: number;
  /** Tope de errores por minuto y cliente (protege de bucles). Por defecto 30. */
  maxErrorsPerMinute?: number;
  /** Mensajes (o regex) que no se reportan. */
  ignoreErrors?: (string | RegExp)[];
  maxBreadcrumbs?: number;

  // Rendimiento
  performance?: PerformanceOptions;

  /**
   * Último filtro antes de encolar cualquier evento: devuelve el evento (puedes modificarlo,
   * p. ej. para quitar datos personales) o `null` para descartarlo.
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
  /** data URL (data:image/png;base64,…) o base64. */
  screenshot?: string;
}

export type FeedbackResult = { queued: false; id: string } | { queued: true; id?: undefined };

// ───────────────────────── Cliente ─────────────────────────

export type Integration = (client: PulsoClient<any>) => void | (() => void) | Promise<void | (() => void)>;
export interface Consent {
  analytics: boolean;
  crashes: boolean;
  performance: boolean;
}

export interface Span {
  /** Termina la medición y la envía. Devuelve la duración en ms. */
  end(attrs?: Attrs): number;
}

export interface PulsoClient<F extends Flags = RegisteredFlags> {
  readonly enabled: boolean;
  clearInspector?: () => void;
  inspect?: () => { session:string; user:string|null; version?:string; premium?:boolean; pending: number; sent: number; events: readonly PulsoEvent[]; online: boolean };
  simulateFlag?: (key: string, value?: FlagValue) => void;
  /** Se resuelve cuando la caché offline está cargada. No espera a la red y nunca falla. */
  readonly ready: Promise<void>;

  // Flags
  getFlag: GetFlag<F>;
  isEnabled: (key: Extract<keyof F, string>, fallback?: boolean) => boolean;
  getAssignment: (key: string) => FlagValue | undefined;
  getFlags: () => Readonly<Flags>;
  subscribe: (listener: () => void) => () => void;
  refreshFlags: () => Promise<void>;

  // Identidad
  /** Asigna el usuario (null al cerrar sesión) y reevalúa los flags. */
  identify: (userId: string | null, traits?: Props) => Promise<void>;
  /** Cierra sesión: olvida el usuario, rota el id anónimo y empieza otra sesión. */
  reset: () => Promise<void>;
  getAnonymousId: () => string | null;
  getSessionId: () => string;
  /**
   * Une este usuario con su `appUserID` de RevenueCat para cruzar ingresos con uso.
   * Si usas `Purchases.logIn(userId)` con el mismo id que `identify`, no hace falta.
   */
  linkRevenueCat: (appUserId: string) => void;

  // Analítica
  track: (name: string, props?: Props) => void;
  screenDuration: (name: string, ms: number) => void;
  screen: (name: string, props?: Props) => void;
  /** Propiedades que se añaden a todos los `track`/`screen`. */
  setSuperProperties: (props: Props) => void;
  getConsent: () => Consent;
  onConsentChange: (listener: (consent: Consent) => void) => () => void;
  setConsent: (changes: Partial<Consent>) => void;
  setAnalytics: (enabled: boolean) => void;

  // Errores
  captureNativeCrash: (report: { type: string; ts: number; stack?: string; version?: string }) => void;
  captureException: (error: unknown, opts?: CaptureOptions) => void;
  captureMessage: (message: string, opts?: CaptureOptions) => void;
  addBreadcrumb: (crumb: Omit<Breadcrumb, "ts">) => void;
  setErrorReporting: (enabled: boolean) => void;
  getRecentErrors: () => { type: string; message: string; ts: number }[];

  // Rendimiento
  startSpan: (name: string, attrs?: Attrs) => Span;
  measure: <T>(name: string, fn: () => T | Promise<T>, attrs?: Attrs) => Promise<T>;
  /** Marca la app como lista para usar: envía `app_start` (ms desde el arranque). */
  markAppReady: (opts?: { startedAt?: number }) => void;
  recordMetric: (name: string, value: number, unit?: PerfEvent["unit"], attrs?: Attrs) => void;

  // Feedback
  sendFeedback: (payload: FeedbackPayload) => Promise<FeedbackResult>;
  requestFeature: (payload: Omit<FeedbackPayload, "kind" | "screenshot">) => Promise<FeedbackResult>;
  reportBug: (payload: Omit<FeedbackPayload, "kind">) => Promise<FeedbackResult>;
  pendingFeedback: () => number;

  /** Envía ya lo pendiente. `keepalive` (web) sobrevive al cierre de la página. */
  flush: (opts?: { keepalive?: boolean }) => Promise<void>;
  close: () => void;
}
