// Names, checks and conversions of alert rules.
import type {
  AlertAction,
  AlertCondition,
  AlertDestination,
  AlertKind,
  AlertMetric,
  AlertRule,
  AlertRuleInput,
  DestinationType,
  Module,
} from "../../api.ts";
import { counted, int } from "../../format.ts";
import { tr } from "../../locale.ts";
import { MAX_DESTINATIONS } from "./RuleForm.tsx";

export const DEFAULT_MIN_BASELINE = 20;

const METRIC_MODULE: Record<AlertMetric, Module> = {
  events: "analytics",
  sessions: "analytics",
  active_users: "analytics",
  errors: "errors",
  revenue: "revenue",
};
/** What a rule can watch in an app with these modules, and what the rule being edited already watches. */
export const metricsFor = (modules: Module[], current?: AlertMetric) =>
  (Object.keys(METRIC_MODULE) as AlertMetric[]).filter((m) => m === current || modules.includes(METRIC_MODULE[m]));
export const kindsFor = (modules: Module[], current?: AlertKind) =>
  (Object.keys(KIND_LABEL) as AlertKind[]).filter(
    (k) => k === current || k === "service" || (k === "metric" ? metricsFor(modules).length > 0 : modules.includes("errors")),
  );

export const KIND_LABEL: Record<AlertKind, string> = {
  new_issue: tr("New issue", "Nueva incidencia"),
  regression: tr("Regression", "Regresión"),
  crash_free: tr("Crash-free sessions", "Sesiones sin fallos"),
  metric: tr("Usage or revenue metric", "Métrica de uso o ingresos"),
  release: tr("Release recommendation", "Recomendación sobre una versión"),
  service: tr("Backend services", "Servicios del backend"),
};

/** As they read after "Notify when the recommendation is to". */
export const ACTION_LABEL: Record<AlertAction, string> = {
  investigate: tr("investigate, pause or roll back", "investigar, pausar o volver atrás"),
  pause: tr("pause or roll back", "pausar o volver atrás"),
  consider_rollback: tr("consider a rollback", "considerar volver atrás"),
};

export const METRIC_LABEL: Record<AlertMetric, string> = {
  events: tr("Events", "Eventos"),
  sessions: tr("Sessions", "Sesiones"),
  active_users: tr("Active users", "Usuarios activos"),
  errors: tr("Errors", "Errores"),
  revenue: tr("Net revenue (USD)", "Ingresos netos (USD)"),
};

/** As they read inside the sentence of the form. */
export const CONDITION_LABEL: Record<AlertCondition, string> = {
  above: tr("go above", "suban de"),
  below: tr("fall below", "bajen de"),
  drops: tr("drop by at least", "caigan al menos un"),
  rises: tr("rise by at least", "suban al menos un"),
};

export const comparesWindows = (c: AlertCondition) => c === "drops" || c === "rises";

/** A metric rule in an app whose only metric is its errors must not speak of usage or revenue. */
export const kindText = (kind: AlertKind, metrics: AlertMetric[]) =>
  kind === "metric" && metrics.length > 0 && metrics.every((m) => m === "errors")
    ? {
        label: tr("Number of errors", "Número de errores"),
        hint: tr(
          "When errors cross a limit or change against the same window 7 days earlier, and again when they are back to normal. Checked every 5 minutes.",
          "Cuando los errores cruzan un límite o cambian respecto a la misma ventana 7 días antes, y otra vez cuando vuelven a la normalidad. Se comprueba cada 5 minutos.",
        ),
      }
    : { label: KIND_LABEL[kind], hint: KIND_HINT[kind] };

const KIND_HINT: Record<AlertKind, string> = {
  new_issue: tr("When an error or crash with a new fingerprint arrives.", "Cuando llega un error o cierre con una huella nueva."),
  regression: tr(
    "When a new occurrence arrives for an issue you marked as resolved.",
    "Cuando llega una nueva aparición de una incidencia que marcaste como resuelta.",
  ),
  crash_free: tr(
    "When the share of sessions without a crash falls below a threshold, and again when it recovers.",
    "Cuando el porcentaje de sesiones sin fallos baja de un umbral, y otra vez cuando se recupera.",
  ),
  metric: tr(
    "When usage or revenue crosses a limit or changes against the same window 7 days earlier, and again when it is back to normal. Checked every 5 minutes.",
    "Cuando el uso o los ingresos cruzan un límite o cambian respecto a la misma ventana 7 días antes, y otra vez cuando vuelven a la normalidad. Se comprueba cada 5 minutos.",
  ),
  release: tr(
    "When an OTA update does worse than the one before it. One notification per update and recommendation, and again only if it gets more urgent. Checked every 6 hours.",
    "Cuando una actualización OTA va peor que la anterior. Un aviso por actualización y recomendación, y otro solo si se vuelve más urgente. Se comprueba cada 6 horas.",
  ),
  service: tr(
    "When a monitor of a service is down, and again when it recovers. What falls together is told together, and nothing is sent during maintenance.",
    "Cuando un monitor de un servicio se cae, y otra vez cuando se recupera. Lo que cae a la vez se avisa junto, y no se envía nada durante un mantenimiento.",
  ),
};

export const TYPE_LABEL: Record<DestinationType, string> = {
  webhook: "Webhook",
  slack: "Slack",
  teams: "Microsoft Teams",
  discord: "Discord",
  email: "Email",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  github: "GitHub Issues",
  jira: "Jira",
};

/** Issue trackers open a ticket for each issue, so they take no metrics, recoveries or digests. */
export const isTracker = (d: AlertDestination) => d.type === "github" || d.type === "jira";
export const takesKind = (d: AlertDestination, kind: AlertKind) => !isTracker(d) || kind === "new_issue" || kind === "regression";

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A threshold as typed, such as "99.5%". `pct` would round it. */
const percent = (n: number) => `${int(n)}${tr("%", "\u00a0%")}`;

const metricCondition = (rule: Extract<AlertRuleInput, { kind: "metric" }>) => {
  const name = METRIC_LABEL[rule.metric];
  const what = rule.eventName ? `${name} "${rule.eventName}"` : name;
  const window = `${rule.windowHours} h`;
  if (rule.condition === "above")
    return tr(`${what} above ${int(rule.threshold)} over ${window}`, `${what} por encima de ${int(rule.threshold)} en ${window}`);
  if (rule.condition === "below")
    return tr(`${what} below ${int(rule.threshold)} over ${window}`, `${what} por debajo de ${int(rule.threshold)} en ${window}`);
  const least = rule.minBaseline ?? DEFAULT_MIN_BASELINE;
  return rule.condition === "drops"
    ? tr(
        `${what} down ${percent(rule.threshold)} or more over ${window} against a week earlier (baseline at least ${int(least)})`,
        `${what}: caída del ${percent(rule.threshold)} o más en ${window} respecto a una semana antes (base mínima ${int(least)})`,
      )
    : tr(
        `${what} up ${percent(rule.threshold)} or more over ${window} against a week earlier (baseline at least ${int(least)})`,
        `${what}: subida del ${percent(rule.threshold)} o más en ${window} respecto a una semana antes (base mínima ${int(least)})`,
      );
};

const serviceCondition = (rule: Extract<AlertRuleInput, { kind: "service" }>) =>
  [
    rule.environment === null ? tr("Every environment", "Todos los entornos") : rule.environment,
    rule.reminders ? tr("with reminders", "con recordatorios") : tr("without reminders", "sin recordatorios"),
    rule.certificates ? tr("with certificates", "con certificados") : tr("without certificates", "sin certificados"),
  ].join(", ");

/** A short sentence describing when a rule fires. */
export const condition = (rule: AlertRuleInput) =>
  rule.kind === "metric"
    ? metricCondition(rule)
    : rule.kind === "crash_free"
      ? tr(
          `Below ${percent(rule.threshold)} over ${rule.windowHours} h (at least ${counted(rule.minSessions, "session", "sessions")})`,
          `Por debajo del ${percent(rule.threshold)} en ${rule.windowHours} h (al menos ${counted(rule.minSessions, "sesión", "sesiones")})`,
        )
      : rule.kind === "release"
        ? tr(`When to ${ACTION_LABEL[rule.minAction]}`, `Cuando toque ${ACTION_LABEL[rule.minAction]}`)
        : rule.kind === "service"
          ? serviceCondition(rule)
          : rule.fatalOnly
            ? tr("Crashes only", "Solo cierres")
            : tr("Errors and crashes", "Errores y cierres");

export type Draft = {
  name: string;
  kind: AlertKind;
  destinations: string[];
  enabled: boolean;
  fatalOnly: boolean;
  threshold: string;
  windowHours: string;
  minSessions: string;
  metric: AlertMetric;
  eventName: string;
  condition: AlertCondition;
  /** Separate from the crash-free threshold, whose default makes no sense for a metric. */
  limit: string;
  minBaseline: string;
  minAction: AlertAction;
  /** Empty for every environment. */
  environment: string;
  reminders: boolean;
  certificates: boolean;
};

/** What a new rule starts with. The only destination there is comes chosen, if it takes the first kind of rule. */
const firstChoice = (destinations: AlertDestination[], kind: AlertKind) =>
  destinations.length === 1 ? destinations.filter((d) => takesKind(d, kind)).map((d) => d.id) : [];

export const blank = (destinations: AlertDestination[], modules: Module[]): Draft => ({
  name: "",
  kind: kindsFor(modules)[0] ?? "new_issue",
  destinations: firstChoice(destinations, kindsFor(modules)[0] ?? "new_issue"),
  enabled: true,
  fatalOnly: false,
  threshold: "99",
  windowHours: "24",
  minSessions: "100",
  metric: metricsFor(modules)[0] ?? "events",
  eventName: "",
  condition: "drops",
  limit: "50",
  minBaseline: String(DEFAULT_MIN_BASELINE),
  minAction: "investigate",
  environment: "",
  reminders: true,
  certificates: true,
});

export const draftOf = (rule: AlertRule): Draft => {
  const draft: Draft = {
    ...blank([], []),
    name: rule.name,
    kind: rule.kind,
    destinations: rule.destinations,
    enabled: rule.enabled,
  };
  if (rule.kind === "crash_free")
    return {
      ...draft,
      threshold: String(rule.threshold),
      windowHours: String(rule.windowHours),
      minSessions: String(rule.minSessions),
    };
  if (rule.kind === "metric")
    return {
      ...draft,
      metric: rule.metric,
      eventName: rule.eventName ?? "",
      condition: rule.condition,
      limit: String(rule.threshold),
      windowHours: String(rule.windowHours),
      minBaseline: String(rule.minBaseline ?? DEFAULT_MIN_BASELINE),
    };
  if (rule.kind === "release") return { ...draft, minAction: rule.minAction };
  if (rule.kind === "service")
    return { ...draft, environment: rule.environment ?? "", reminders: rule.reminders, certificates: rule.certificates };
  return { ...draft, fatalOnly: rule.fatalOnly };
};

/** The part of a rule that says when it fires. */
export type Trigger = AlertRuleInput extends infer R
  ? R extends unknown
    ? Omit<R, "name" | "destinations" | "enabled">
    : never
  : never;
export type Field = "name" | "destinations" | "limit" | "window" | "minimum";
type Problem = { problem: string; field: Field };

export const triggerOf = (d: Draft): Problem | { trigger: Trigger } => {
  const windowHours = Number(d.windowHours);
  const windowProblem: Problem | null =
    !Number.isInteger(windowHours) || windowHours < 1 || windowHours > 168
      ? { problem: tr("Use a window of 1 to 168 hours.", "Usa una ventana de 1 a 168 horas."), field: "window" }
      : null;
  if (d.kind === "metric") {
    const threshold = Number(d.limit);
    const minBaseline = Number(d.minBaseline);
    const relative = comparesWindows(d.condition);
    const most = d.condition === "drops" ? 100 : 100_000;
    if (relative && !(threshold > 0 && threshold <= most))
      return {
        problem: tr(`Use a percentage above 0, up to ${most}.`, `Usa un porcentaje mayor que 0, hasta ${most}.`),
        field: "limit",
      };
    if (!relative && (!d.limit.trim() || !Number.isFinite(threshold) || (threshold < 0 && d.metric !== "revenue")))
      return { problem: tr("Enter a threshold of 0 or more.", "Escribe un umbral de 0 o más."), field: "limit" };
    if (windowProblem) return windowProblem;
    if (relative && !(minBaseline >= 1))
      return { problem: tr("Use a minimum baseline of 1 or more.", "Usa una base mínima de 1 o más."), field: "minimum" };
    const eventName = d.metric === "events" ? d.eventName.trim() : "";
    return {
      trigger: {
        kind: d.kind,
        metric: d.metric,
        ...(eventName ? { eventName } : {}),
        condition: d.condition,
        threshold,
        windowHours,
        ...(relative ? { minBaseline } : {}),
      },
    };
  }
  if (d.kind === "release") return { trigger: { kind: d.kind, minAction: d.minAction } };
  if (d.kind === "service") {
    const { kind, reminders, certificates } = d;
    return { trigger: { kind, environment: d.environment.trim() || null, reminders, certificates } };
  }
  if (d.kind !== "crash_free") return { trigger: { kind: d.kind, fatalOnly: d.fatalOnly } };
  const threshold = Number(d.threshold);
  const minSessions = Number(d.minSessions);
  if (!Number.isFinite(threshold) || threshold < 50 || threshold > 100)
    return { problem: tr("Use a threshold from 50 to 100%.", "Usa un umbral de 50 a 100 %."), field: "limit" };
  if (windowProblem) return windowProblem;
  if (!Number.isInteger(minSessions) || minSessions < 1 || minSessions > 1_000_000)
    return { problem: tr("Use a whole number of sessions.", "Usa un número entero de sesiones."), field: "minimum" };
  return { trigger: { kind: "crash_free", threshold, windowHours, minSessions } };
};

export const check = (d: Draft): Problem | { input: AlertRuleInput } => {
  const name = d.name.trim();
  if (!name || name.length > 80)
    return { problem: tr("Enter a name of up to 80 characters.", "Escribe un nombre de hasta 80 caracteres."), field: "name" };
  if (d.destinations.length === 0)
    return { problem: tr("Choose at least one destination.", "Elige al menos un destino."), field: "destinations" };
  if (d.destinations.length > MAX_DESTINATIONS)
    return {
      problem: tr(`Choose up to ${MAX_DESTINATIONS} destinations.`, `Elige como máximo ${MAX_DESTINATIONS} destinos.`),
      field: "destinations",
    };
  const checked = triggerOf(d);
  if ("problem" in checked) return checked;
  return { input: { name, destinations: d.destinations, enabled: d.enabled, ...checked.trigger } };
};

/** Why a draft cannot be saved, or the request body when it can. */
export const toInput = (d: Draft): { problem: string } | { input: AlertRuleInput } => {
  const checked = check(d);
  return "problem" in checked ? { problem: checked.problem } : checked;
};
