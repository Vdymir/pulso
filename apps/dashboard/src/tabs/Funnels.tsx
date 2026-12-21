import "./metrics.css";
import { tr } from "../locale.ts";
import { useEffect, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import {
  api,
  type EventStat,
  type FunnelBreakdown,
  type FunnelBreakdownBy,
  type FunnelMode,
  type FunnelStep,
  type PropertyFilter,
} from "../api.ts";
import { ChartCard, type Column, DataTable } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { type DayRange, lastDays } from "../csv.ts";
import { int, pct, seconds } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";
import { Definitions } from "../definitions.tsx";
import { PathsCard } from "./Paths.tsx";
import { FilterEditor, filterBody, filterReady } from "./PropertyFilters.tsx";

/** Saved funnel definition. Fields after `windowHours` were added later and stay optional for stored definitions. */
type Saved = {
  steps: string[];
  windowHours: number;
  where?: PropertyFilter[][];
  mode?: FunnelMode;
  breakdown?: FunnelBreakdownBy | "";
};

const segmentLabel = (by: FunnelBreakdownBy, value: string) =>
  value === "unknown" ? tr("Unknown", "Desconocido") : by === "app_version" ? `v${value}` : value;

export const FunnelsTab = ({ app, days }: TabProps) => {
  const events = useApi<{ track: EventStat[]; screen: EventStat[] }>(`/api/apps/${app.id}/events?days=90`);
  const [saved, setSaved] = useStored<Saved>(`pulso:funnel:${app.id}`, { steps: ["", ""], windowHours: 24 });
  const [result, setResult] = useState<FunnelStep[] | null>(null);
  const [split, setSplit] = useState<FunnelBreakdown | null>(null);
  const [range, setRange] = useState<DayRange>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const names = [...new Set([...(events.data?.track ?? []), ...(events.data?.screen ?? [])].map((e) => e.name))].sort();
  const steps = saved.steps;
  const mode = saved.mode ?? "closed";
  const breakdown = saved.breakdown ?? "";
  const where = (i: number) => saved.where?.[i] ?? [];
  const valid = steps.length >= 2 && steps.every(Boolean) && steps.every((_, i) => where(i).every(filterReady));

  const run = async () => {
    if (!valid) return;
    setLoading(true);
    setError(null);
    const body = {
      steps: steps.map((s, i) => (where(i).length > 0 ? { event: s, where: where(i).map(filterBody) } : s)),
      days,
      windowHours: saved.windowHours,
      ...(mode === "open" ? { mode } : {}),
    };
    try {
      const [steps, segments] = await Promise.all([
        api<FunnelStep[]>(`/api/apps/${app.id}/funnel`, { method: "POST", body }),
        breakdown
          ? api<FunnelBreakdown>(`/api/apps/${app.id}/funnel/breakdown`, { method: "POST", body: { ...body, by: breakdown } })
          : Promise.resolve(null),
      ]);
      setResult(steps);
      setRange(lastDays(days));
      setSplit(segments);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };
  // Recalcula el embudo guardado al entrar o al cambiar el rango.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void run(), [days, app.id]);

  const setStep = (i: number, v: string) =>
    setSaved({
      ...saved,
      steps: steps.map((s, j) => (j === i ? v : s)),
      // Property names belong to an event: a new event starts without filters.
      where: steps.map((s, j) => (j === i && s !== v ? [] : where(j))),
    });
  const setWhere = (i: number, filters: PropertyFilter[]) =>
    setSaved({ ...saved, where: steps.map((_, j) => (j === i ? filters : where(j))) });
  const removeStep = (i: number) =>
    setSaved({
      ...saved,
      steps: steps.filter((_, j) => j !== i),
      where: steps.map((_, j) => where(j)).filter((_, j) => j !== i),
    });
  const first = mode === "open" ? Math.max(0, ...(result ?? []).map((s) => s.users)) : (result?.[0]?.users ?? 0);
  const stepLabel = (i: number) => `${tr("Step ", "Paso ")}${i + 1}`;
  const segmentColumns: Column<FunnelBreakdown["segments"][number]>[] = split
    ? [
        {
          key: "v",
          label: tr("Segment", "Segmento"),
          render: (r) => segmentLabel(split.by, r.value),
          value: (r) => r.value,
        },
        { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
        ...(result ?? []).slice(1).map((s, k) => ({
          key: `s${k + 1}`,
          label: `${k + 2}. ${s.name}`,
          num: true,
          render: (r: FunnelBreakdown["segments"][number]) => pct(r.steps[k + 1]?.conversion),
          csvLabel: ratioHeader(`${k + 2}. ${s.name}`),
          value: (r: FunnelBreakdown["segments"][number]) => r.steps[k + 1]?.conversion,
        })),
      ]
    : [];

  return (
    <div className="stack">
      <section className="card stack">
        <h2>{tr("Define funnel", "Definir embudo")}</h2>
        {steps.map((s, i) => (
          <div className="stack funnel-step" key={i}>
            <div className="row">
              <span className="muted" style={{ width: 54 }}>
                {tr("Step", "Paso")} {i + 1}
              </span>
              <select value={s} onChange={(e) => setStep(i, e.target.value)} aria-label={stepLabel(i)}>
                <option value="">{tr("Select an event…", "Elige un evento…")}</option>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
              {steps.length > 2 && (
                <button type="button" onClick={() => removeStep(i)} aria-label={tr("Remove step", "Quitar paso")}>
                  {tr("Remove", "Quitar")}
                </button>
              )}
            </div>
            <FilterEditor appId={app.id} event={s} filters={where(i)} onChange={(f) => setWhere(i, f)} label={stepLabel(i)} />
          </div>
        ))}
        <div className="row">
          <button type="button" disabled={steps.length >= 10} onClick={() => setSaved({ ...saved, steps: [...steps, ""] })}>
            {tr("Add step", "Añadir paso")}
          </button>
          <label className="row">
            <span className="muted">{tr("Window", "Ventana")}</span>
            <input
              type="number"
              min={1}
              max={2160}
              value={saved.windowHours}
              onChange={(e) => setSaved({ ...saved, windowHours: Number(e.target.value) || 24 })}
              style={{ width: 80 }}
            />
            <span className="muted">{tr("hours", "horas")}</span>
          </label>
          <label className="row">
            <span className="muted">{tr("Entry", "Entrada")}</span>
            <select value={mode} onChange={(e) => setSaved({ ...saved, mode: e.target.value as FunnelMode })}>
              <option value="closed">{tr("Closed: start at step 1", "Cerrado: desde el paso 1")}</option>
              <option value="open">{tr("Open: start at any step", "Abierto: desde cualquier paso")}</option>
            </select>
          </label>
          <label className="row">
            <span className="muted">{tr("Breakdown", "Desglose")}</span>
            <select
              value={breakdown}
              onChange={(e) => setSaved({ ...saved, breakdown: e.target.value as FunnelBreakdownBy | "" })}
            >
              <option value="">{tr("None", "Ninguno")}</option>
              <option value="platform">{tr("Platform", "Plataforma")}</option>
              <option value="app_version">{tr("App version", "Versión de la app")}</option>
            </select>
          </label>
          <button className="primary" disabled={!valid || loading} onClick={run}>
            {tr("Calculate", "Calcular")}
          </button>
        </div>
        {error && <div className="error-box">{error}</div>}
      </section>
      {result && (
        <div className={loading ? "loading" : undefined}>
          <ChartCard
            title={tr("Conversion", "Conversión")}
            subtitle={`${tr("last ", "últimos ")}${days}${tr(" days · window ", " días · ventana ")}${saved.windowHours} h${
              mode === "open" ? tr(" · open", " · abierto") : ""
            }`}
            csv={{ report: "funnel", range, disabled: loading }}
            table={{
              rows: result,
              columns: [
                { key: "n", label: tr("Step", "Paso"), render: (r) => r.name, value: (r) => r.name },
                { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
                {
                  key: "c",
                  label: tr("Overall conversion", "Conversión total"),
                  num: true,
                  render: (r) => pct(r.conversion),
                  csvLabel: ratioHeader(tr("Overall conversion", "Conversión total")),
                  value: (r) => r.conversion,
                },
                {
                  key: "s",
                  label: tr("From previous step", "Desde el paso anterior"),
                  num: true,
                  render: (r) => pct(r.stepConversion),
                  csvLabel: ratioHeader(tr("From previous step", "Desde el paso anterior")),
                  value: (r) => r.stepConversion,
                },
                {
                  key: "t",
                  label: tr("Median time", "Tiempo mediano"),
                  num: true,
                  render: (r) => seconds(r.medianSecFromPrev),
                  csvLabel: `${tr("Median time", "Tiempo mediano")} (s)`,
                  value: (r) => r.medianSecFromPrev,
                },
              ],
            }}
          >
            <div className="barlist">
              {result.map((s, i) => (
                <div className="bar-row" key={i} tabIndex={0} title={`${s.name}: ${int(s.users)}${tr(" users", " usuarios")}`}>
                  <span className="name">
                    {i + 1}. {s.name}
                    {where(i).length > 0 && <span className="muted"> · {tr("filtered", "filtrado")}</span>}
                  </span>
                  <span className="bar-track">
                    <span className="bar" style={{ width: `${first ? Math.max((s.users / first) * 70, 0.5) : 0.5}%` }} />
                    <span className="bar-value">
                      {int(s.users)} · {pct(s.conversion)}
                      {i > 0 && (
                        <span className="muted">
                          {" "}
                          {tr("· step", "· paso")} {pct(s.stepConversion)} · {seconds(s.medianSecFromPrev)}
                        </span>
                      )}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </ChartCard>
        </div>
      )}
      {result && split && (
        <section className={`card${loading ? " loading" : ""}`} data-testid="funnel-breakdown">
          <div className="card-head">
            <h2>
              {split.by === "platform"
                ? tr("Conversion by platform", "Conversión por plataforma")
                : tr("Conversion by app version", "Conversión por versión de la app")}
            </h2>
            <span className="sub">{tr("as of the entry event", "según el evento de entrada")}</span>
            <span className="spacer" />
            <CsvButton
              report="funnel-breakdown"
              title={tr("Funnel breakdown", "Desglose del embudo")}
              columns={segmentColumns}
              rows={split.segments}
              range={range}
              disabled={loading}
            />
          </div>
          <DataTable rows={split.segments} columns={segmentColumns} />
          {split.omitted > 0 && (
            <p className="muted">
              {tr(`${split.omitted} smaller segments are not shown.`, `No se muestran ${split.omitted} segmentos más pequeños.`)}
            </p>
          )}
        </section>
      )}
      <PathsCard appId={app.id} days={days} names={names} />
      <Definitions metrics={["funnel", "funnelOpen", "funnelTime", "funnelFilters", "funnelBreakdown", "paths"]} />
    </div>
  );
};
