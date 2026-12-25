// Names, limits, checks and starting points of saved reports.
import type { Report, ReportInput, ReportMetric, ReportRange, ReportRun, ReportWidget } from "../../api.ts";
import { isoDay } from "../../csv.ts";
import { int, pct, shortDay } from "../../format.ts";
import { decimal, tr } from "../../locale.ts";

/** Same limits as apps/server/src/reports.ts. */
export const MAX_WIDGETS = 12;
export const MAX_LIST = 20;
export const MAX_PLATFORMS = 10;
export const MAX_VERSIONS = 20;
export const RANGE_DAYS = [7, 14, 30, 90, 180, 365];

export const METRIC_LABEL: Record<ReportMetric, string> = {
  active_users: tr("Active users", "Usuarios activos"),
  sessions: tr("Sessions", "Sesiones"),
  crash_free_sessions: tr("Crash-free sessions", "Sesiones sin fallos"),
  events: tr("Events", "Eventos"),
  errors: tr("Errors", "Errores"),
  crashes: tr("Crashes", "Cierres"),
};

export const TYPE_LABEL: Record<ReportWidget["type"], string> = {
  kpi: tr("Number", "Cifra"),
  trend: tr("Daily trend", "Tendencia diaria"),
  top_events: tr("Top events", "Eventos principales"),
  breakdown: tr("Breakdown", "Desglose"),
  top_issues: tr("Top issues", "Incidencias principales"),
};

export const DIMENSION_LABEL = { platform: tr("platform", "plataforma"), app_version: tr("app version", "versión de la app") };

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
export const isRate = (metric: string) => metric === "crash_free_sessions";
export const formatMetric = (metric: string, v: number | null) => (isRate(metric) ? pct(v) : int(v));

/** The title a widget shows when it has none of its own. */
export const widgetTitle = (w: ReportWidget) => {
  if (w.title) return w.title;
  switch (w.type) {
    case "kpi":
      return w.metric === "events" && w.event ? w.event : METRIC_LABEL[w.metric];
    case "trend":
      return tr(
        `${w.metric === "events" && w.event ? w.event : METRIC_LABEL[w.metric]} per day`,
        `${w.metric === "events" && w.event ? w.event : METRIC_LABEL[w.metric]} por día`,
      );
    case "top_events":
      return w.kind === "screen" ? tr("Top screens", "Pantallas principales") : TYPE_LABEL.top_events;
    case "breakdown":
      return tr(
        `${METRIC_LABEL[w.metric]} by ${DIMENSION_LABEL[w.dimension]}`,
        `${METRIC_LABEL[w.metric]} por ${DIMENSION_LABEL[w.dimension]}`,
      );
    case "top_issues":
      return w.fatalOnly ? tr("Top crashes", "Cierres principales") : TYPE_LABEL.top_issues;
  }
};

/** How a KPI compares with the period before it: a relative change for counts, points for rates. */
export const change = (metric: ReportMetric, value: number | null, previous: number | null) => {
  if (value === null || previous === null) return null;
  if (isRate(metric)) {
    const points = (value - previous) * 100;
    return tr(
      `${points >= 0 ? "+" : "−"}${decimal(Math.abs(points), 1)} pts vs previous period`,
      `${points >= 0 ? "+" : "−"}${decimal(Math.abs(points), 1)} p. p. frente al periodo anterior`,
    );
  }
  if (previous === 0) return value === 0 ? tr("No change", "Sin cambios") : tr("New this period", "Nuevo en este periodo");
  const ratio = (value - previous) / previous;
  return tr(
    `${ratio >= 0 ? "+" : "−"}${decimal(Math.abs(ratio) * 100, 1)}% vs previous period`,
    `${ratio >= 0 ? "+" : "−"}${decimal(Math.abs(ratio) * 100, 1)} % frente al periodo anterior`,
  );
};

/** Moves the widget at `index` by `delta` places. Out-of-range moves return the list unchanged. */
export const move = <T>(list: readonly T[], index: number, delta: number): T[] => {
  const target = index + delta;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item as T);
  return next;
};

export const rangeLabel = (r: ReportRange) =>
  r.type === "relative" ? tr(`Last ${r.days} days`, `Últimos ${r.days} días`) : `${r.from} → ${r.to}`;

export const newId = () => `w${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;

export const blankReport = (): ReportInput => ({
  name: "",
  description: "",
  visibility: "private",
  definition: {
    range: { type: "relative", days: 30 },
    filters: { platforms: [], appVersions: [] },
    widgets: [
      { id: "users", type: "kpi", metric: "active_users" },
      { id: "sessions", type: "kpi", metric: "sessions" },
      { id: "crash-free", type: "kpi", metric: "crash_free_sessions" },
      { id: "trend", type: "trend", metric: "sessions" },
    ],
  },
});

export const inputOf = (r: Report): ReportInput => ({
  name: r.name,
  description: r.description,
  visibility: r.visibility,
  definition: r.definition,
});

/** Why a report cannot be saved, or null when it can. */
export const reportProblem = (d: ReportInput): string | null => {
  const name = d.name.trim();
  if (!name || name.length > 80) return tr("Enter a name of up to 80 characters.", "Escribe un nombre de hasta 80 caracteres.");
  if (d.description.length > 500)
    return tr("Keep the description under 500 characters.", "La descripción debe tener menos de 500 caracteres.");
  if (d.definition.widgets.length > MAX_WIDGETS)
    return tr(`Use at most ${MAX_WIDGETS} widgets.`, `Usa como máximo ${MAX_WIDGETS} widgets.`);
  const r = d.definition.range;
  if (r.type === "absolute") {
    if (!r.from || !r.to || r.from > r.to)
      return tr("Choose a start date before the end date.", "Elige una fecha de inicio anterior a la de fin.");
    if ((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 >= 366)
      return tr("Use a range of at most 366 days.", "Usa un rango de 366 días como máximo.");
  }
  return null;
};

/** A new report that already answers a common question. `create` fills in the draft; nothing is saved until then. */
export const startingPoints: { id: string; shows: string; create: () => ReportInput }[] = (
  [
    {
      id: "health",
      name: tr("Weekly health", "Salud semanal"),
      shows: tr(
        "Active users, sessions, crash-free sessions, and sessions per day.",
        "Usuarios activos, sesiones, sesiones sin fallos y sesiones por día.",
      ),
      days: 7,
      widgets: [
        { id: "users", type: "kpi", metric: "active_users" },
        { id: "sessions", type: "kpi", metric: "sessions" },
        { id: "crash-free", type: "kpi", metric: "crash_free_sessions" },
        { id: "trend", type: "trend", metric: "sessions" },
      ],
    },
    {
      id: "release",
      name: tr("Release check", "Revisión de versión"),
      shows: tr(
        "Crash-free sessions by app version, and the crashes that happen most.",
        "Sesiones sin fallos por versión de la app y los cierres más frecuentes.",
      ),
      days: 7,
      widgets: [
        { id: "versions", type: "breakdown", dimension: "app_version", metric: "crash_free_sessions", limit: 10 },
        { id: "crashes", type: "top_issues", fatalOnly: true, limit: 10 },
      ],
    },
    {
      id: "growth",
      name: tr("Growth", "Crecimiento"),
      shows: tr(
        "Active users, sessions, top events, and sessions by platform.",
        "Usuarios activos, sesiones, eventos principales y sesiones por plataforma.",
      ),
      days: 30,
      widgets: [
        { id: "users", type: "kpi", metric: "active_users" },
        { id: "sessions", type: "kpi", metric: "sessions" },
        { id: "events", type: "top_events", kind: "track", limit: 10 },
        { id: "platforms", type: "breakdown", dimension: "platform", metric: "sessions", limit: 10 },
      ],
    },
  ] satisfies { id: string; name: string; shows: string; days: number; widgets: ReportWidget[] }[]
).map(({ id, name, shows, days, widgets }) => ({
  id,
  shows,
  create: () => ({
    ...blankReport(),
    name,
    definition: { range: { type: "relative", days }, filters: { platforms: [], appVersions: [] }, widgets },
  }),
}));

/** "Nov 22 to Dec 21": the days the figures cover, and what they are compared with when they show a change. */
export const reportPeriod = (run: ReportRun) => {
  const from = shortDay(isoDay(run.range.from));
  const to = shortDay(isoDay(run.range.to));
  const compared = run.widgets.some((w) => w.type === "kpi" && "previous" in w && w.previous !== null);
  return compared
    ? tr(
        `${from} to ${to}, compared with the ${run.range.days} days before`,
        `Del ${from} al ${to}, comparado con los ${run.range.days} días anteriores`,
      )
    : tr(`${from} to ${to}`, `Del ${from} al ${to}`);
};

export const visibilityName = (visibility: ReportInput["visibility"]) =>
  visibility === "shared" ? tr("Shared", "Compartido") : tr("Private", "Privado");
