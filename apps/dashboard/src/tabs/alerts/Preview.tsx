// Estimates how often a rule would have fired, from the days before.
import { useState } from "react";
import type { Overview } from "../../api.ts";
import { useWidth } from "../../charts.tsx";
import { int, money, netOf, pct, shortDay } from "../../format.ts";
import { type ReleaseFlag, useExtra, useReleases } from "../../hooks.ts";
import { locale, tr } from "../../locale.ts";
import { crashFreeDomain, placeFlags } from "../../recorder.tsx";
import { Loading } from "../../section.tsx";
import { comparesWindows, DEFAULT_MIN_BASELINE, type Draft, type Trigger, triggerOf } from "./rules.ts";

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
export const Preview = ({ appId, draft }: { appId: string; draft: Draft }) => {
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
