import "../styles/setup.css";
import { useId, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import {
  type AlertCondition,
  type AlertDelivery,
  type AlertDestination,
  type AlertKind,
  type AlertMetric,
  type AlertRule,
  type AlertRuleInput,
  type AlertsState,
  api,
  type DestinationType,
  type Overview,
} from "../api.ts";
import { type Column, DataTable, useWidth } from "../charts.tsx";
import { isoDay } from "../csv.ts";
import { Dialog } from "../Dialog.tsx";
import { counted, date, int, money, netOf, pct, shortDay } from "../format.ts";
import { type ReleaseFlag, useApi, useExtra, useReleases } from "../hooks.ts";
import { Level, LevelIcon } from "../level.tsx";
import { locale, tr } from "../locale.ts";
import { crashFreeDomain, placeFlags } from "../recorder.tsx";
import { JumpLinks, Loading, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { Digests } from "./Digests.tsx";
import { Outcome, Sentence, useFormFocus } from "./Settings.tsx";

/** Same limits as `ruleSchema` in apps/server/src/alerts.ts. */
const MAX_DESTINATIONS = 5;
const DEFAULT_MIN_BASELINE = 20;

export const KIND_LABEL: Record<AlertKind, string> = {
  new_issue: tr("New issue", "Nueva incidencia"),
  regression: tr("Regression", "Regresión"),
  crash_free: tr("Crash-free sessions", "Sesiones sin fallos"),
  metric: tr("Usage or revenue metric", "Métrica de uso o ingresos"),
};

const METRIC_LABEL: Record<AlertMetric, string> = {
  events: tr("Events", "Eventos"),
  sessions: tr("Sessions", "Sesiones"),
  active_users: tr("Active users", "Usuarios activos"),
  errors: tr("Errors", "Errores"),
  revenue: tr("Net revenue (USD)", "Ingresos netos (USD)"),
};

/** As they read inside the sentence of the form. */
const CONDITION_LABEL: Record<AlertCondition, string> = {
  above: tr("go above", "suban de"),
  below: tr("fall below", "bajen de"),
  drops: tr("drop by at least", "caigan al menos un"),
  rises: tr("rise by at least", "suban al menos un"),
};

const comparesWindows = (c: AlertCondition) => c === "drops" || c === "rises";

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
};

const TYPE_LABEL: Record<DestinationType, string> = {
  webhook: "Webhook",
  slack: "Slack",
  teams: "Microsoft Teams",
  discord: "Discord",
  email: "Email",
};

const DELIVERY_KIND: Record<AlertDelivery["kind"], string> = {
  ...KIND_LABEL,
  crash_free_recovered: tr("Recovered", "Recuperado"),
  metric_recovered: tr("Recovered", "Recuperado"),
  test: tr("Test", "Prueba"),
  digest: tr("Digest", "Resumen"),
};

const DELIVERY_STATUS: Record<AlertDelivery["status"], string> = {
  pending: tr("Pending", "Pendiente"),
  sent: tr("Delivered", "Entregada"),
  failed: tr("Failed", "Fallida"),
  suppressed: tr("Suppressed (hourly limit)", "Omitida (límite por hora)"),
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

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

/** A short sentence describing when a rule fires. */
export const condition = (rule: AlertRuleInput) =>
  rule.kind === "metric"
    ? metricCondition(rule)
    : rule.kind === "crash_free"
      ? tr(
          `Below ${percent(rule.threshold)} over ${rule.windowHours} h (at least ${counted(rule.minSessions, "session", "sessions")})`,
          `Por debajo del ${percent(rule.threshold)} en ${rule.windowHours} h (al menos ${counted(rule.minSessions, "sesión", "sesiones")})`,
        )
      : rule.fatalOnly
        ? tr("Crashes only", "Solo cierres")
        : tr("Errors and crashes", "Errores y cierres");

type Draft = {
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
};

const blank = (destinations: AlertDestination[]): Draft => ({
  name: "",
  kind: "new_issue",
  destinations: destinations.length === 1 ? [destinations[0]?.id as string] : [],
  enabled: true,
  fatalOnly: false,
  threshold: "99",
  windowHours: "24",
  minSessions: "100",
  metric: "events",
  eventName: "",
  condition: "drops",
  limit: "50",
  minBaseline: String(DEFAULT_MIN_BASELINE),
});

const draftOf = (rule: AlertRule): Draft => {
  const draft: Draft = {
    ...blank([]),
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
  return { ...draft, fatalOnly: rule.fatalOnly };
};

/** The part of a rule that says when it fires. */
type Trigger = AlertRuleInput extends infer R
  ? R extends unknown
    ? Omit<R, "name" | "destinations" | "enabled">
    : never
  : never;
type Field = "name" | "destinations" | "limit" | "window" | "minimum";
type Problem = { problem: string; field: Field };

const triggerOf = (d: Draft): Problem | { trigger: Trigger } => {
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

const check = (d: Draft): Problem | { input: AlertRuleInput } => {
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

// ───────── Preview ─────────

type Day = Overview["daily"][number];

const PREVIEW_DAYS = 30;
/** Today is unfinished and left out. A window lasts up to 7 days, and its baseline is 7 days before. */
const PREVIEW_FETCH = PREVIEW_DAYS + 1 + 7 + 7;

/** Whether daily totals can stand for the window of a rule, or what is in the way. */
export const previewable = (t: Trigger): "yes" | "kind" | "window" => {
  if (t.kind === "crash_free") return "yes";
  // Issues are single events, events have no daily series here, and people cannot be added up across days.
  if (t.kind !== "metric" || t.metric === "events" || t.metric === "active_users") return "kind";
  return t.windowHours % 24 === 0 ? "yes" : "window";
};

export interface Estimate {
  days: string[];
  /** What the rule would have compared each day: a percentage, an amount or a change in %. Null when it cannot tell. */
  values: (number | null)[];
  hits: boolean[];
  /** Where the line is, on the scale of `values`. */
  limit: number;
}

/**
 * On which of the last complete days a rule would have fired, from daily totals. The server checks a rolling window
 * every few minutes, so this is only an estimate: always say so next to it. `daily` ends today.
 */
export const estimate = (t: Trigger, daily: readonly Day[], count = PREVIEW_DAYS): Estimate | null => {
  if (previewable(t) !== "yes" || (t.kind !== "metric" && t.kind !== "crash_free")) return null;
  const rows = daily.slice(0, -1);
  if (rows.length === 0) return null;
  const started = rows.findIndex((d) => d.users > 0 || d.sessions > 0 || d.errors > 0 || d.revenue !== 0);
  const span = Math.max(1, Math.round(t.windowHours / 24));
  /** The window that ends on a day, or null when it reaches back before the app sent anything. */
  const window = (end: number) => (started === -1 || end - span + 1 < started ? null : rows.slice(end - span + 1, end + 1));
  const total = (days: readonly Day[], key: "sessions" | "crashed" | "errors" | "revenue") =>
    // The server compares net revenue, so a refund counts against the day it was made.
    days.reduce((sum, d) => sum + (key === "revenue" ? netOf(d) : d[key]), 0);

  const valueAt = (end: number): number | null => {
    const days = window(end);
    if (!days) return null;
    if (t.kind === "crash_free") {
      const sessions = total(days, "sessions");
      const inWindow = (sessions * t.windowHours) / (24 * span);
      return sessions > 0 && inWindow >= t.minSessions
        ? Math.round((1 - total(days, "crashed") / sessions) * 10_000) / 100
        : null;
    }
    const metric = t.metric as "sessions" | "errors" | "revenue";
    const value = total(days, metric);
    if (!comparesWindows(t.condition)) return value;
    const earlier = window(end - 7);
    const baseline = earlier && total(earlier, metric);
    if (baseline === null || baseline < (t.minBaseline ?? DEFAULT_MIN_BASELINE)) return null;
    return ((value - baseline) / baseline) * 100;
  };
  const direction = t.kind === "crash_free" ? "below" : t.condition;
  const limit = direction === "drops" ? -t.threshold : t.threshold;
  const fires = (v: number) =>
    direction === "above" ? v > limit : direction === "below" ? v < limit : direction === "drops" ? v <= limit : v >= limit;

  const from = Math.max(0, rows.length - count);
  const values = rows.slice(from).map((_, i) => valueAt(from + i));
  return { days: rows.slice(from).map((d) => d.day), values, hits: values.map((v) => v !== null && fires(v)), limit };
};

const signed = (n: number) => `${n > 0 ? "+" : ""}${pct(n / 100)}`;
const formatOf = (t: Trigger): ((n: number) => string) =>
  t.kind === "crash_free"
    ? (n) => pct(n / 100)
    : t.kind === "metric" && comparesWindows(t.condition)
      ? signed
      : t.kind === "metric" && t.metric === "revenue"
        ? money
        : (n) => int(Math.round(n));

const CHART = { height: 150, top: 26 };

/** The daily values against the limit of the rule. The sentence above it says the same in words. */
const LimitChart = ({
  data: { days, values, hits, limit },
  format,
  domain,
  releases,
  label,
}: {
  data: Estimate;
  format: (n: number) => string;
  domain: [number, number];
  releases: ReleaseFlag[];
  label: string;
}) => {
  const [ref, width] = useWidth();
  const [lo, hi] = domain;
  // "100%" for "100.0%": the ends of the scale are round numbers.
  const round = (n: number) => format(n).replace(locale === "es" ? /,0+(?!\d)/ : /\.0+(?!\d)/, "");
  const texts = [round(hi), round(limit), round(lo)];
  const plot = Math.max(width - Math.max(...texts.map((text) => text.length * 6.2 + 8)), 40);
  const band = plot / days.length;
  const x = (i: number) => (i + 0.5) * band;
  const bottom = CHART.height - 1;
  const y = (v: number) => CHART.top + (1 - (v - lo) / (hi - lo || 1)) * (bottom - CHART.top);
  const flags = placeFlags(releases, days, x, plot);
  const line = values
    .map((v, i) => (v === null ? "" : `${typeof values[i - 1] === "number" ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`))
    .join("");
  const ends = [CHART.top, bottom - 4];
  return (
    <div className="rec set-chart" ref={ref}>
      <svg width={width} height={CHART.height + 18} role="img" aria-label={label}>
        <line className="rec-grid" x1={0} x2={plot} y1={CHART.top} y2={CHART.top} />
        <line className="rec-grid" x1={0} x2={plot} y1={bottom} y2={bottom} />
        {flags.map((f) => (
          <g key={f.label}>
            <line className="rec-release" x1={x(f.i)} x2={x(f.i)} y1={3} y2={bottom} />
            <path className="rec-flag" d={`M${x(f.i)} 3h7l-2 4 2 4h-7z`} />
            {f.text && (
              <text className="rec-version" x={f.text.x} y={12} textAnchor={f.text.anchor}>
                {f.label}
              </text>
            )}
          </g>
        ))}
        <path className="rec-line rec-trace" d={line} />
        <line className="set-limit" x1={0} x2={plot} y1={y(limit)} y2={y(limit)} />
        {values.map((v, i) =>
          v !== null && hits[i] ? <circle key={i} className="rec-point rec-critical" cx={x(i)} cy={y(v)} r={3.5} /> : null,
        )}
        <text x={width} y={CHART.top + 4} textAnchor="end">
          {texts[0]}
        </text>
        <text x={width} y={bottom} textAnchor="end">
          {texts[2]}
        </text>
        {ends.every((end) => Math.abs(end - y(limit)) > 13) && (
          <text className="set-limit-text" x={width} y={y(limit) + 4} textAnchor="end">
            {texts[1]}
          </text>
        )}
        <text x={0} y={CHART.height + 14}>
          {shortDay(days[0] as string)}
        </text>
        <text x={plot} y={CHART.height + 14} textAnchor="end">
          {shortDay(days.at(-1) as string)}
        </text>
      </svg>
    </div>
  );
};

const isOverview = (x: unknown): x is Overview => Array.isArray((x as Overview | null)?.daily);

/** What a rule would have done lately, so nobody has to guess a threshold. */
const Preview = ({ appId, draft }: { appId: string; draft: Draft }) => {
  const checked = triggerOf(draft);
  const trigger = "trigger" in checked ? checked.trigger : null;
  const can = trigger ? previewable(trigger) : null;
  // Asked once, the first time a rule can use it: the limits only change how it is read.
  const [wanted, setWanted] = useState(false);
  if (can === "yes" && !wanted) setWanted(true);
  const { data, settled, failed } = useExtra(
    wanted ? `/api/apps/${encodeURIComponent(appId)}/overview?days=${PREVIEW_FETCH}` : null,
    isOverview,
  );
  const releases = useReleases(encodeURIComponent(appId), wanted && data ? PREVIEW_FETCH : null).flags;
  if (failed && can === "yes") return null;
  const title = <h3>{tr("With the last 30 days", "Con los últimos 30 días")}</h3>;
  if (can !== "yes")
    return (
      <div className="set-preview">
        {title}
        <p className="muted small">
          {can === "window"
            ? tr(
                "The preview needs a window of whole days, such as 24 or 48 hours.",
                "La vista previa necesita una ventana de días completos, como 24 o 48 horas.",
              )
            : can === "kind"
              ? tr(
                  "This kind of rule has no preview: daily totals cannot tell when it would have fired.",
                  "Este tipo de regla no tiene vista previa: los totales diarios no permiten saber cuándo habría saltado.",
                )
              : tr("Complete the rule to see its preview.", "Completa la regla para ver su vista previa.")}
        </p>
      </div>
    );
  const data30 = data && trigger ? estimate(trigger, data.daily) : null;
  if (!settled)
    return (
      <div className="set-preview">
        {title}
        <Loading rows={1} height={CHART.height + 50} />
      </div>
    );
  const known = data30?.values.filter((v) => v !== null) ?? [];
  if (!data30 || !trigger || known.length === 0)
    return (
      <div className="set-preview">
        {title}
        <p className="muted small">
          {tr(
            "There is not enough data yet to estimate this rule.",
            "Todavía no hay datos suficientes para hacer una estimación.",
          )}
        </p>
      </div>
    );
  const format = formatOf(trigger);
  const under = trigger.kind === "crash_free" || (trigger.kind === "metric" && ["below", "drops"].includes(trigger.condition));
  const count = data30.hits.filter(Boolean).length;
  const last = data30.days[data30.hits.lastIndexOf(true)];
  const unknown = data30.values.length - known.length;
  const all = [...known, data30.limit];
  const domain: [number, number] =
    trigger.kind === "crash_free"
      ? (crashFreeDomain(all.map((v) => v / 100)).map((v) => v * 100) as [number, number])
      : [Math.min(0, ...all), Math.max(0, ...all) || 1];
  const total = data30.days.length;
  const windowHours = "windowHours" in trigger ? trigger.windowHours : 24;
  return (
    <div className="set-preview">
      {title}
      <p className="set-hits">
        <b>{count}</b>{" "}
        {under
          ? tr(`of ${total} days below the line`, `de ${total} días por debajo de la línea`)
          : tr(`of ${total} days above the line`, `de ${total} días por encima de la línea`)}
      </p>
      <LimitChart
        data={data30}
        format={format}
        domain={domain}
        releases={releases}
        label={tr(
          `Value per day, with the limit at ${format(data30.limit)}`,
          `Valor por día, con el límite en ${format(data30.limit)}`,
        )}
      />
      <p className="sub">
        {last && tr(`The last one was on ${shortDay(last)}. `, `El último fue el ${shortDay(last)}. `)}
        {unknown > 0 &&
          (unknown === 1
            ? tr("1 day has too little data to tell. ", "1 día tiene muy pocos datos para saberlo. ")
            : tr(`${unknown} days have too little data to tell. `, `${unknown} días tienen muy pocos datos para saberlo. `))}
        {tr(
          `Estimated from the totals of complete days; the real rule checks a rolling ${windowHours} hours.`,
          `Estimación con los totales de días completos; la regla real revisa las últimas ${windowHours} horas en cada momento.`,
        )}
      </p>
    </div>
  );
};

// ───────── Form ─────────

const RuleForm = ({
  appId,
  destinations,
  rule,
  onDone,
  onCancel,
}: {
  appId: string;
  destinations: AlertDestination[];
  rule: AlertRule | null;
  onDone: (message: string) => void;
  onCancel: () => void;
}) => {
  const [draft, setDraft] = useState<Draft>(() => (rule ? draftOf(rule) : blank(destinations)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field?: Field } | null>(null);
  const form = useFormFocus();
  const id = useId();
  const update = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
  };
  /** Marks the control that has the problem, and points it at the message. */
  const bad = (field: Field) =>
    error?.field === field ? { "aria-invalid": true, "aria-describedby": `${id}-problem` } : undefined;
  const problem = (...fields: Field[]) =>
    error?.field && fields.includes(error.field) ? (
      <span className="field-error set-problem" id={`${id}-problem`}>
        <LevelIcon level="act" size={12} />
        {error.text}
      </span>
    ) : null;

  const submit = async () => {
    const checked = check(draft);
    if ("problem" in checked) {
      setError({ text: checked.problem, field: checked.field });
      form.current?.querySelector<HTMLElement>(`[data-field="${checked.field}"]`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const path = `/api/apps/${encodeURIComponent(appId)}/alerts${rule ? `/${encodeURIComponent(rule.id)}` : ""}`;
      await api<AlertRule>(path, { method: rule ? "PUT" : "POST", body: checked.input });
      onDone(rule ? tr("Alert rule saved.", "Regla de alerta guardada.") : tr("Alert rule created.", "Regla de alerta creada."));
    } catch (err) {
      setError({ text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const relative = comparesWindows(draft.condition);
  const windowInput = (
    <input
      className="set-number"
      type="number"
      min={1}
      max={168}
      step="any"
      data-field="window"
      aria-label={tr("Window (hours)", "Ventana (horas)")}
      value={draft.windowHours}
      {...bad("window")}
      onChange={(e) => update({ windowHours: e.target.value })}
    />
  );

  return (
    <form
      ref={form}
      className="set-form set-split"
      aria-labelledby={`${id}-title`}
      // The checks below explain a problem next to its field, in the language of the page.
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <div className="set-fields">
        <h2 id={`${id}-title`}>
          {rule ? tr("Edit alert rule", "Editar regla de alerta") : tr("New alert rule", "Nueva regla de alerta")}
        </h2>
        <label className="field set-name">
          <span>{tr("Notify on", "Avisar de")}</span>
          <select
            value={draft.kind}
            aria-describedby={`${id}-kind`}
            onChange={(e) => update({ kind: e.target.value as AlertKind })}
          >
            {(Object.keys(KIND_LABEL) as AlertKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <p id={`${id}-kind`} className="sub set-under">
          {KIND_HINT[draft.kind]}
        </p>
        {draft.kind === "metric" ? (
          <div>
            <Sentence
              text={
                relative
                  ? tr(
                      "Notify when {metric} {condition} {limit} over {window} compared with the same hours a week earlier, if there were at least {minimum} then",
                      "Avisar cuando {metric} {condition} {limit} en {window} respecto a las mismas horas de la semana anterior, si entonces hubo al menos {minimum}",
                    )
                  : tr(
                      "Notify when {metric} {condition} {limit} over the last {window}",
                      "Avisar cuando {metric} {condition} {limit} en las últimas {window}",
                    )
              }
              parts={{
                metric: (
                  <>
                    <select
                      aria-label={tr("Metric", "Métrica")}
                      value={draft.metric}
                      onChange={(e) => update({ metric: e.target.value as AlertMetric })}
                    >
                      {(Object.keys(METRIC_LABEL) as AlertMetric[]).map((m) => (
                        <option key={m} value={m}>
                          {METRIC_LABEL[m]}
                        </option>
                      ))}
                    </select>
                    {draft.metric === "events" && (
                      <>
                        {" "}
                        {tr("named", "con el nombre")}{" "}
                        <input
                          className="set-event"
                          aria-label={tr("Event name (optional)", "Nombre del evento (opcional)")}
                          placeholder={tr("any name", "cualquiera")}
                          value={draft.eventName}
                          maxLength={200}
                          autoCapitalize="off"
                          spellCheck={false}
                          onChange={(e) => update({ eventName: e.target.value })}
                        />
                      </>
                    )}
                  </>
                ),
                condition: (
                  <select
                    aria-label={tr("Condition", "Condición")}
                    value={draft.condition}
                    onChange={(e) => update({ condition: e.target.value as AlertCondition })}
                  >
                    {(Object.keys(CONDITION_LABEL) as AlertCondition[]).map((c) => (
                      <option key={c} value={c}>
                        {CONDITION_LABEL[c]}
                      </option>
                    ))}
                  </select>
                ),
                limit: (
                  <span className="set-unit">
                    {!relative && draft.metric === "revenue" && "$"}
                    <input
                      className="set-number"
                      type="number"
                      inputMode="decimal"
                      step="any"
                      data-field="limit"
                      aria-label={relative ? tr("Change (%)", "Cambio (%)") : tr("Threshold", "Umbral")}
                      value={draft.limit}
                      {...bad("limit")}
                      onChange={(e) => update({ limit: e.target.value })}
                    />
                    {relative && "%"}
                  </span>
                ),
                window: (
                  <span className="set-unit">
                    {windowInput} {tr("hours", "horas")}
                  </span>
                ),
                minimum: (
                  <input
                    className="set-number"
                    type="number"
                    min={1}
                    step="any"
                    data-field="minimum"
                    aria-label={tr("Minimum baseline", "Base mínima")}
                    value={draft.minBaseline}
                    {...bad("minimum")}
                    onChange={(e) => update({ minBaseline: e.target.value })}
                  />
                ),
              }}
            />
            {problem("limit", "window", "minimum")}
            {relative && (
              <p className="sub">
                {tr(
                  "Small numbers make the percentage jump. The minimum keeps quiet hours from waking you up.",
                  "Con números pequeños el porcentaje da saltos. El mínimo evita avisos en horas tranquilas.",
                )}
              </p>
            )}
          </div>
        ) : draft.kind === "crash_free" ? (
          <div>
            <Sentence
              text={tr(
                "Notify when crash-free sessions fall below {limit} over the last {window} and there were at least {minimum}",
                "Avisar cuando las sesiones sin fallos bajen del {limit} en las últimas {window} y haya habido al menos {minimum}",
              )}
              parts={{
                limit: (
                  <span className="set-unit">
                    <input
                      className="set-number"
                      type="number"
                      inputMode="decimal"
                      min={50}
                      max={100}
                      step={0.1}
                      data-field="limit"
                      aria-label={tr("Threshold (%)", "Umbral (%)")}
                      value={draft.threshold}
                      {...bad("limit")}
                      onChange={(e) => update({ threshold: e.target.value })}
                    />
                    %
                  </span>
                ),
                window: (
                  <span className="set-unit">
                    {windowInput} {tr("hours", "horas")}
                  </span>
                ),
                minimum: (
                  <span className="set-unit">
                    <input
                      className="set-number"
                      type="number"
                      min={1}
                      step="any"
                      data-field="minimum"
                      aria-label={tr("Minimum sessions", "Sesiones mínimas")}
                      value={draft.minSessions}
                      {...bad("minimum")}
                      onChange={(e) => update({ minSessions: e.target.value })}
                    />{" "}
                    {tr("sessions", "sesiones")}
                  </span>
                ),
              }}
            />
            {problem("limit", "window", "minimum")}
            <p className="sub">
              {tr(
                "Few sessions make the percentage jump. The minimum keeps quiet nights from waking you up.",
                "Con pocas sesiones el porcentaje da saltos. El mínimo evita avisos en noches tranquilas.",
              )}
            </p>
          </div>
        ) : (
          <label className="choice">
            <input type="checkbox" checked={draft.fatalOnly} onChange={(e) => update({ fatalOnly: e.target.checked })} />
            <span>
              <strong>{tr("Crashes only", "Solo cierres")}</strong>
              <small>{tr("Ignore handled, non-fatal errors.", "Ignora los errores controlados que no cierran la app.")}</small>
            </span>
          </label>
        )}
        <fieldset className="choices" aria-describedby={error?.field === "destinations" ? `${id}-problem` : undefined}>
          <legend>{tr("Send to", "Enviar a")}</legend>
          {destinations.map((d, i) => (
            <label key={d.id} className="choice">
              <input
                type="checkbox"
                data-field={i === 0 ? "destinations" : undefined}
                checked={draft.destinations.includes(d.id)}
                onChange={(e) =>
                  update({
                    destinations: e.target.checked
                      ? [...draft.destinations, d.id]
                      : draft.destinations.filter((id) => id !== d.id),
                  })
                }
              />
              <span>
                {d.name} <span className="muted">{TYPE_LABEL[d.type]}</span>
              </span>
            </label>
          ))}
          {problem("destinations")}
        </fieldset>
        <label className="field set-name">
          <span>{tr("Name", "Nombre")}</span>
          <input
            value={draft.name}
            maxLength={80}
            required
            data-field="name"
            {...bad("name")}
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
        {problem("name") ?? <p className="sub set-under">{tr("Appears in the notification.", "Aparece en la notificación.")}</p>}
        <label className="choice">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
          <span>
            <strong>{tr("Enabled", "Activada")}</strong>
          </span>
        </label>
        {error && (
          <div className="error-box" role="alert">
            {error.text}
          </div>
        )}
        <div className="set-acts">
          <button className="primary" aria-disabled={busy}>
            {busy ? tr("Saving…", "Guardando…") : rule ? tr("Save rule", "Guardar regla") : tr("Create rule", "Crear regla")}
          </button>
          <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
            {tr("Cancel", "Cancelar")}
          </button>
        </div>
      </div>
      <Preview appId={appId} draft={draft} />
    </form>
  );
};

// ───────── Screen ─────────

/** "Delivered", or in red "Failed: HTTP 404". A pending one that already failed says why it is still waiting. */
const DeliveryStatus = ({ delivery: { status, lastError } }: { delivery: AlertDelivery }) => {
  const text = lastError ? `${DELIVERY_STATUS[status]}: ${lastError}` : DELIVERY_STATUS[status];
  return status === "failed" ? (
    <span className="status act">
      <LevelIcon level="act" size={12} />
      <span>{text}</span>
    </span>
  ) : (
    text
  );
};

const AlertsView = ({ appId, state, reload }: { appId: string; state: AlertsState; reload: () => void }) => {
  const canManage = useAccess().can("manage");
  const [editing, setEditing] = useState<AlertRule | "new" | null>(null);
  const [deleting, setDeletingRule] = useState<AlertRule | null>(null);
  const [deletingDigest, setDeletingDigest] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const deleteTitle = useId();
  const names = new Map(state.destinations.map((d) => [d.id, d.name]));
  const base = `/api/apps/${encodeURIComponent(appId)}/alerts`;

  // An old error does not belong in a dialog that opens, nor on the page once it closes.
  const setDeleting = (rule: AlertRule | null) => {
    setError(null);
    setDeletingRule(rule);
  };

  /** Runs an API call and reports the outcome. Resolves to whether it worked. */
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    setStatus("");
    try {
      await action();
      setStatus(done);
      reload();
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const ruleColumns: Column<AlertRule>[] = [
    {
      key: "name",
      label: tr("Rule", "Regla"),
      render: (r) => (
        <>
          <strong>{r.name}</strong>
          <div className="sub">
            {/* A metric rule already names its metric. */}
            {r.kind !== "metric" && `${KIND_LABEL[r.kind]}: `}
            <span>{condition(r)}</span>
          </div>
        </>
      ),
    },
    {
      key: "destinations",
      label: tr("Sends to", "Avisa a"),
      render: (r) => r.destinations.map((id) => names.get(id) ?? id).join(", "),
    },
    {
      key: "state",
      label: tr("Now", "Ahora"),
      render: (r) =>
        !r.enabled ? (
          tr("Paused", "En pausa")
        ) : r.state === "firing" ? (
          <Level level="act">
            {r.kind === "metric" ? tr("Triggered", "Disparada") : tr("Below threshold", "Bajo el umbral")}
          </Level>
        ) : (
          tr("Active", "Activa")
        ),
    },
    {
      key: "fired",
      label: tr("Last fired", "Último aviso"),
      num: true,
      render: (r) => (r.lastFiredAt ? shortDay(isoDay(r.lastFiredAt)) : tr("Never", "Nunca")),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            label: "",
            render: (r: AlertRule) => (
              <span className="set-row-acts">
                <button
                  type="button"
                  className="quiet"
                  aria-label={tr(`Edit ${r.name}`, `Editar ${r.name}`)}
                  onClick={() => setEditing(r)}
                >
                  {tr("Edit", "Editar")}
                </button>
                <button
                  type="button"
                  className="quiet danger"
                  aria-label={tr(`Delete ${r.name}`, `Borrar ${r.name}`)}
                  onClick={() => setDeleting(r)}
                >
                  {tr("Delete", "Borrar")}
                </button>
              </span>
            ),
          },
        ]
      : []),
  ];

  const destinations = (
    <Section
      id="destinations"
      title={tr("Destinations", "Destinos")}
      note={tr("Set by whoever runs this server", "Los define quien administra este servidor")}
    >
      {state.destinations.length === 0 ? (
        <div className="set-empty">
          <p>
            {tr(
              "No destinations are configured yet. See docs/alerts.md to add a webhook, Slack, Teams, Discord or email destination.",
              "Todavía no hay destinos configurados. Consulta docs/alerts.es.md para añadir un webhook, Slack, Teams, Discord o email.",
            )}
          </p>
        </div>
      ) : (
        <DataTable
          rows={state.destinations}
          columns={[
            { key: "name", label: tr("Name", "Nombre"), render: (d) => <strong>{d.name}</strong> },
            { key: "type", label: tr("Type", "Tipo"), render: (d) => TYPE_LABEL[d.type] },
            ...(canManage
              ? [
                  {
                    key: "actions",
                    label: "",
                    render: (d: AlertDestination) => (
                      <span className="set-row-acts">
                        <button
                          type="button"
                          className="quiet"
                          disabled={busy}
                          aria-label={tr(`Send test to ${d.name}`, `Enviar prueba a ${d.name}`)}
                          onClick={() =>
                            void run(
                              () => api(`${base}/test`, { method: "POST", body: { destination: d.id } }),
                              tr(`Test notification queued for ${d.name}.`, `Notificación de prueba en cola para ${d.name}.`),
                            )
                          }
                        >
                          {tr("Send test", "Enviar prueba")}
                        </button>
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}
      <p className="sub set-after">
        {tr(
          "They live in PULSO_ALERT_DESTINATIONS. Their addresses and secrets stay on the server.",
          "Están en PULSO_ALERT_DESTINATIONS. Sus direcciones y secretos se quedan en el servidor.",
        )}
      </p>
    </Section>
  );
  // Without a destination nothing else on the page works, so it comes first.
  const first = state.destinations.length === 0;

  return (
    <div className="stack">
      <JumpLinks
        items={[
          { id: "rules", label: tr("Rules", "Reglas") },
          { id: "digests", label: tr("Digests", "Resúmenes") },
          { id: "notifications", label: tr("Recent notifications", "Notificaciones recientes") },
          { id: "destinations", label: tr("Destinations", "Destinos") },
        ]}
      />
      {!canManage && (
        <p className="notice">
          {tr(
            "Only people who can manage apps can change alert rules.",
            "Solo quien puede gestionar apps puede cambiar las reglas de alerta.",
          )}
        </p>
      )}
      {first && destinations}

      {editing !== null && (
        <RuleForm
          key={editing === "new" ? "new" : editing.id}
          appId={appId}
          destinations={state.destinations}
          rule={editing === "new" ? null : editing}
          onCancel={() => setEditing(null)}
          onDone={(message) => {
            setEditing(null);
            setStatus(message);
            reload();
          }}
        />
      )}

      <Section
        id="rules"
        title={tr("Rules", "Reglas")}
        tools={
          canManage &&
          !first && (
            // Kept in place while the form is open, so focus can come back to it.
            <button type="button" className="primary" hidden={editing !== null} onClick={() => setEditing("new")}>
              {tr("New rule", "Nueva regla")}
            </button>
          )
        }
      >
        {state.rules.length === 0 ? (
          <div className="set-empty">
            <h3>{tr("No alert rules yet", "Todavía no hay reglas de alerta")}</h3>
            <p>
              {tr(
                "A rule tells you when something breaks or a number moves, so you do not have to look here to find out.",
                "Una regla te avisa cuando algo falla o cambia una cifra, sin que tengas que venir a mirarlo.",
              )}
            </p>
          </div>
        ) : (
          <DataTable rows={state.rules} columns={ruleColumns} />
        )}
      </Section>

      <Digests
        appId={appId}
        destinations={state.destinations}
        digests={state.digests ?? []}
        canManage={canManage}
        busy={busy}
        run={run}
        error={error}
        onDeleting={(open) => {
          setError(null);
          setDeletingDigest(open);
        }}
        onSaved={(message) => {
          setStatus(message);
          reload();
        }}
      />

      <Section id="notifications" title={tr("Recent notifications", "Notificaciones recientes")}>
        {state.deliveries.length === 0 ? (
          <div className="set-empty">
            <h3>{tr("No notifications yet", "Todavía no hay notificaciones")}</h3>
            <p>
              {tr(
                "Alerts, digests and tests appear here with their result.",
                "Aquí aparecen las alertas, los resúmenes y las pruebas, con su resultado.",
              )}
            </p>
          </div>
        ) : (
          <DataTable
            rows={state.deliveries}
            limit={10}
            columns={[
              { key: "at", label: tr("Created", "Creada"), render: (d) => date(d.createdAt) },
              { key: "kind", label: tr("Type", "Tipo"), render: (d) => DELIVERY_KIND[d.kind] },
              {
                key: "destination",
                label: tr("Destination", "Destino"),
                render: (d) => names.get(d.destination) ?? d.destination,
              },
              { key: "summary", label: tr("Summary", "Resumen"), render: (d) => d.summary ?? "—" },
              { key: "attempts", label: tr("Attempts", "Intentos"), num: true, render: (d) => int(d.attempts) },
              { key: "status", label: tr("Status", "Estado"), render: (d) => <DeliveryStatus delivery={d} /> },
            ]}
          />
        )}
      </Section>

      {!first && destinations}
      <Outcome status={status} error={deleting || deletingDigest ? null : error} />

      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${deleting.name}"?`, `¿Borrar «${deleting.name}»?`)}</h2>
          <p>
            {tr(
              "The rule stops sending notifications and its pending notifications are dropped.",
              "La regla deja de enviar notificaciones y se descartan las que tenía pendientes.",
            )}
          </p>
          {error && (
            <div className="error-box" role="alert">
              {error}
            </div>
          )}
          <div className="set-acts">
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void run(
                  () => api(`${base}/${encodeURIComponent(deleting.id)}`, { method: "DELETE" }),
                  tr("Alert rule deleted.", "Regla de alerta borrada."),
                ).then((ok) => ok && setDeleting(null))
              }
            >
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete rule", "Borrar regla")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setDeleting(null)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

export const AlertsTab = ({ app }: TabProps) => {
  const { data, error, reload } = useApi<AlertsState>(`/api/apps/${encodeURIComponent(app.id)}/alerts?locale=${locale}`);
  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  if (!data)
    return (
      <Section title={tr("Rules", "Reglas")}>
        <Loading height={56} />
      </Section>
    );
  return <AlertsView appId={app.id} state={data} reload={reload} />;
};
