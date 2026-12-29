// What a notification says, in English and Spanish.

import { describeProbe, type ProbeKind } from "./probe-alert-text.ts";
import { describeRelease } from "./release-alert-text.ts";
import type { AlertCondition, AlertKind, AlertMetric } from "./alert-rules.ts";
import { describeService, type ServiceFacts, type ServiceKind } from "./service-alert-text.ts";

/** A `service` rule sends notifications of several kinds, and none with its own name. */
export type NotificationKind =
  Exclude<AlertKind, "service"> | ServiceKind | ProbeKind | "crash_free_recovered" | "metric_recovered" | "test" | "digest";

/**
 * A number of a digest and the same one for the previous period. `null` means there is no data, never zero.
 * `change` is a percentage of `previous` (percentage points for rates), or null when it cannot be told.
 */
export interface DigestNumber {
  value: number | null;
  previous: number | null;
  change: number | null;
}

/** What a digest reports: aggregates of one app, never anything about a single user. */
export interface DigestFacts {
  digestId: string;
  frequency: "daily" | "weekly";
  timeZone: string;
  /** First and last day of the period in `timeZone`, as YYYY-MM-DD. */
  from: string;
  to: string;
  /** Sent with "Send now". */
  test: boolean;
  /** Absent, like `sessions`, when the app does not use analytics. */
  activeUsers?: DigestNumber;
  sessions?: DigestNumber;
  /** Percentage of sessions without a crash. Absent when the app does not use errors, or uses them without sessions. */
  crashFreeSessions?: DigestNumber;
  /** Absent when the app does not use errors. */
  newIssues?: DigestNumber;
  /** Absent when the app has no RevenueCat production data or does not use revenue. */
  netRevenue?: DigestNumber;
  topIssues: { type: string; title: string; users: number }[];
  topEvents: (DigestNumber & { name: string })[];
}

type NotificationBase = {
  app: { id: string; name: string };
  /** Dashboard link to the issue or app. */
  url: string;
  at: number;
};

/** What a notification says, kept apart from how each destination type formats it. Never holds PII. */
export type Notification = NotificationBase &
  (
    | {
        kind: Exclude<NotificationKind, "digest" | ServiceKind>;
        /** Facts the text is built from: issue type, scrubbed message, release, rate… */
        facts: Record<string, string | number | null>;
      }
    | { kind: "digest"; facts: DigestFacts }
    | { kind: ServiceKind; facts: ServiceFacts }
  );

const esNumber = new Intl.NumberFormat("es", { maximumFractionDigits: 6 });
/** "12.345,6", as Spanish writes it. */
const es = (n: number) => esNumber.format(n);
/** "1,4 %": Spanish puts a space before the sign, which must not wrap to the next line. */
const esPct = (n: number) => `${es(n)}\u00a0%`;

const TEXT = {
  en: {
    number: (n: number) => String(n),
    percent: (n: number) => `${n}%`,
    new_issue: "New issue",
    regression: "Regression",
    crash_free: "Crash-free sessions below threshold",
    crash_free_recovered: "Crash-free sessions recovered",
    metric: "Metric alert",
    metric_recovered: "Metric back to normal",
    test: "Test notification",
    testBody: "Alerts from Pulso reach this destination.",
    rate: (rate: number, threshold: number, sessions: number, hours: number) =>
      `${rate}% crash-free sessions (threshold ${threshold}%) over ${sessions} sessions in the last ${hours} h`,
    metrics: {
      events: "Events",
      sessions: "Sessions",
      active_users: "Active users",
      errors: "Errors",
      revenue: "Net revenue (USD)",
    },
    window: (metric: string, hours: number, value: number) => `${metric} in the last ${hours} h: ${value}`,
    limit: { above: (t: number) => `alerts above ${t}`, below: (t: number) => `alerts below ${t}` },
    compared: (change: number, baseline: number) =>
      `${change < 0 ? "down" : "up"} ${Math.abs(change)}% from ${baseline} a week earlier`,
    change: { drops: (t: number) => `alerts on a drop of ${t}%`, rises: (t: number) => `alerts on a rise of ${t}%` },
    release: "Release",
    open: "Open in Pulso",
    digest: {
      daily: "Daily digest",
      weekly: "Weekly digest",
      test: "test",
      period: (from: string, to: string, zone: string) => (from === to ? `${from} (${zone})` : `${from} to ${to} (${zone})`),
      compared: { daily: "Changes are against the day before.", weekly: "Changes are against the 7 days before." },
      activeUsers: "Active users",
      sessions: "Sessions",
      crashFreeSessions: "Crash-free sessions",
      newIssues: "New issues",
      netRevenue: "Net revenue (USD)",
      topIssues: "New issues that reached most users:",
      users: (n: number) => (n === 1 ? "1 user" : `${n} users`),
      topEvents: "Top events:",
      noData: "no data",
      noComparison: "no earlier data",
      previous: (value: string) => `before: ${value}`,
      versus: (change: string, value: string) => `${change} from ${value}`,
      points: "points",
    },
  },
  es: {
    number: es,
    percent: esPct,
    new_issue: "Nueva incidencia",
    regression: "Regresión",
    crash_free: "Sesiones sin crashes por debajo del umbral",
    crash_free_recovered: "Sesiones sin crashes recuperadas",
    metric: "Alerta de métrica",
    metric_recovered: "Métrica de vuelta a la normalidad",
    test: "Notificación de prueba",
    testBody: "Las alertas de Pulso llegan a este destino.",
    rate: (rate: number, threshold: number, sessions: number, hours: number) =>
      `${esPct(rate)} de sesiones sin crashes (umbral ${esPct(threshold)}) en ${es(sessions)} sesiones de las últimas ${hours} h`,
    metrics: {
      events: "Eventos",
      sessions: "Sesiones",
      active_users: "Usuarios activos",
      errors: "Errores",
      revenue: "Ingresos netos (USD)",
    },
    window: (metric: string, hours: number, value: number) => `${metric} en las últimas ${hours} h: ${es(value)}`,
    limit: { above: (t: number) => `avisa por encima de ${es(t)}`, below: (t: number) => `avisa por debajo de ${es(t)}` },
    compared: (change: number, baseline: number) =>
      `${change < 0 ? "bajan" : "suben"} un ${esPct(Math.abs(change))} desde ${es(baseline)} una semana antes`,
    change: { drops: (t: number) => `avisa al bajar un ${esPct(t)}`, rises: (t: number) => `avisa al subir un ${esPct(t)}` },
    release: "Versión",
    open: "Abrir en Pulso",
    digest: {
      daily: "Resumen diario",
      weekly: "Resumen semanal",
      test: "prueba",
      period: (from: string, to: string, zone: string) => (from === to ? `${from} (${zone})` : `Del ${from} al ${to} (${zone})`),
      compared: { daily: "Cambios respecto al día anterior.", weekly: "Cambios respecto a los 7 días anteriores." },
      activeUsers: "Usuarios activos",
      sessions: "Sesiones",
      crashFreeSessions: "Sesiones sin crashes",
      newIssues: "Nuevas incidencias",
      netRevenue: "Ingresos netos (USD)",
      topIssues: "Nuevas incidencias que llegaron a más usuarios:",
      users: (n: number) => (n === 1 ? "1 usuario" : `${es(n)} usuarios`),
      topEvents: "Eventos principales:",
      noData: "sin datos",
      noComparison: "sin datos anteriores",
      previous: (value: string) => `antes: ${value}`,
      versus: (change: string, value: string) => `${change} desde ${value}`,
      points: "puntos",
    },
  },
} as const;

/** Puts a plus sign before what `format` writes for a rise. */
const signed = (n: number, format: (n: number) => string) => `${n > 0 ? "+" : ""}${format(n)}`;

/** Title and lines of a digest. The first line states the period, and is what the delivery history shows. */
const describeDigest = (app: string, f: DigestFacts, locale: "en" | "es") => {
  const { number, percent, digest: t } = TEXT[locale];
  /** "120 (+20% from 100)", or why there is nothing to compare with. */
  const show = (n: DigestNumber, rate = false) => {
    const write = rate ? percent : number;
    if (n.value === null) return t.noData;
    const value = write(n.value);
    if (n.previous === null) return `${value} (${t.noComparison})`;
    const previous = write(n.previous);
    if (n.change === null) return `${value} (${t.previous(previous)})`;
    const change = rate ? `${signed(n.change, number)} ${t.points}` : signed(n.change, percent);
    return `${value} (${t.versus(change, previous)})`;
  };
  const lines = [
    t.period(f.from, f.to, f.timeZone),
    t.compared[f.frequency],
    ...(f.activeUsers ? [`${t.activeUsers}: ${show(f.activeUsers)}`] : []),
    ...(f.sessions ? [`${t.sessions}: ${show(f.sessions)}`] : []),
    ...(f.crashFreeSessions ? [`${t.crashFreeSessions}: ${show(f.crashFreeSessions, true)}`] : []),
    ...(f.newIssues ? [`${t.newIssues}: ${show(f.newIssues)}`] : []),
    ...(f.netRevenue ? [`${t.netRevenue}: ${show(f.netRevenue)}`] : []),
  ];
  if (f.topIssues.length > 0)
    lines.push(t.topIssues, ...f.topIssues.map((i, k) => `${k + 1}. ${i.type}: ${i.title} (${t.users(i.users)})`));
  if (f.topEvents.length > 0) lines.push(t.topEvents, ...f.topEvents.map((e, k) => `${k + 1}. ${e.name}: ${show(e)}`));
  const title = `[${app}] ${t[f.frequency]}${f.test ? ` (${t.test})` : ""}`;
  return { title, lines, open: TEXT[locale].open };
};

const isAboutServices = (n: Notification): n is NotificationBase & { kind: ServiceKind; facts: ServiceFacts } =>
  n.kind === "certificate" || n.kind.startsWith("service_");

/** Title and plain-text lines of a notification in the destination's language. */
export const describe = (n: Notification, locale: "en" | "es" = "en") => {
  if (n.kind === "digest") return describeDigest(n.app.name, n.facts, locale);
  const t = TEXT[locale];
  if (isAboutServices(n)) return { ...describeService(n.app.name, n.kind, n.facts, locale), open: t.open };
  const f = n.facts;
  if (n.kind === "release") return { ...describeRelease(n.app.name, f, locale), open: t.open };
  if (n.kind === "probe_silent" || n.kind === "probe_silent_recovered")
    return { ...describeProbe(n.kind, f, locale), open: t.open };
  const title = `[${n.app.name}] ${t[n.kind]}`;
  const lines: string[] = [];
  if (n.kind === "new_issue" || n.kind === "regression") {
    lines.push(`${f.type ?? "Error"}: ${f.message ?? ""}`.trim());
    if (f.culprit) lines.push(String(f.culprit));
    if (f.release) lines.push(`${t.release}: ${f.release}`);
  } else if (n.kind === "crash_free" || n.kind === "crash_free_recovered") {
    lines.push(t.rate(Number(f.rate), Number(f.threshold), Number(f.sessions), Number(f.windowHours)));
  } else if (n.kind === "metric" || n.kind === "metric_recovered") {
    const name = t.metrics[f.metric as AlertMetric];
    const label = f.eventName ? `${name} “${f.eventName}”` : name;
    const condition = f.condition as AlertCondition;
    const current = t.window(label, Number(f.windowHours), Number(f.value));
    lines.push(
      condition === "above" || condition === "below"
        ? `${current} (${t.limit[condition](Number(f.threshold))})`
        : `${current}, ${t.compared(Number(f.change), Number(f.baseline))} (${t.change[condition](Number(f.threshold))})`,
    );
  } else lines.push(t.testBody);
  return { title, lines, open: t.open };
};

/** Text no longer than `max`, without half an emoji at the end. */
export const cut = (s: string, max: number) => s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
