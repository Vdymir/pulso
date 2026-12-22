import "../styles/explore.css";
import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  api,
  type EventStat,
  type FunnelBreakdown,
  type FunnelBreakdownBy,
  type FunnelMode,
  type FunnelStep,
  type PropertyFilter,
} from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { type Column, DataTable } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { type DayRange, lastDays } from "../csv.ts";
import { Definitions } from "../definitions.tsx";
import { counted, int, pct, platformName, seconds } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";
import { locale, tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";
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
/** What was calculated, with the definition it belongs to: the one on screen may have changed since. */
type Result = { steps: FunnelStep[]; split: FunnelBreakdown | null; range: DayRange; of: Saved };

const MAX_STEPS = 10;

const segmentLabel = (by: FunnelBreakdownBy, value: string) =>
  value === "unknown" ? tr("Unknown", "Desconocido") : by === "app_version" ? `v${value}` : platformName(value);

const whereOf = (saved: Saved, i: number) => saved.where?.[i] ?? [];

const isReady = (saved: Saved) =>
  saved.steps.length >= 2 && saved.steps.every(Boolean) && saved.steps.every((_, i) => whereOf(saved, i).every(filterReady));

/**
 * How many people did not go on after each step but the last. In an open funnel people also enter at later steps, so the
 * loss is counted from those who went on and not from the size of the next step.
 */
export const losses = (steps: readonly FunnelStep[]) =>
  steps.slice(1).map((next, i) => {
    const users = steps[i]?.users ?? 0;
    return Math.max(0, users - Math.round(users * (next.stepConversion ?? 0)));
  });

/** The step that loses the most people, or -1 when there is nothing to compare or nobody left. */
export const biggestLoss = (lost: readonly number[]) => {
  const most = Math.max(0, ...lost);
  return lost.length > 1 && most > 0 ? lost.indexOf(most) : -1;
};

const stepColumns: Column<FunnelStep>[] = [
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
];

/** The steps as bars from one left edge, with what is lost between each pair. */
const Steps = ({ steps, of }: { steps: FunnelStep[]; of: Saved }) => {
  const lost = losses(steps);
  const worst = biggestLoss(lost);
  return (
    <ol className="funnel">
      {steps.map((step, i) => {
        const left = lost[i];
        const next = steps[i + 1];
        const filters = whereOf(of, i).length;
        return (
          <li key={i}>
            <div className="funnel-row">
              <span className="name">
                {i + 1}. {step.name}
                {filters > 0 && <span className="muted"> · {tr("filtered", "filtrado")}</span>}
              </span>
              <span className="funnel-track">
                <span className="bar" style={{ width: `${Math.max((step.conversion ?? 0) * 100, 0.3)}%` }} />
              </span>
              <span className="funnel-users">{counted(step.users, tr("user", "usuario"), tr("users", "usuarios"))}</span>
              <span className="funnel-share">{pct(step.conversion)}</span>
            </div>
            {next && left !== undefined && (
              <p className={`funnel-gap${i === worst ? " worst" : ""}`}>
                <strong>
                  {left === 0
                    ? tr("Nobody left here", "Nadie se fue aquí")
                    : i === worst
                      ? tr(`Biggest loss: ${int(left)} left here`, `La mayor pérdida: aquí se van ${int(left)}`)
                      : tr(`${int(left)} left here`, left === 1 ? "Aquí se va 1" : `Aquí se van ${int(left)}`)}
                </strong>
                <span>
                  {tr(`${pct(next.stepConversion)} went on`, `Sigue el ${pct(next.stepConversion)}`)}
                  {next.medianSecFromPrev !== null &&
                    tr(`, in ${seconds(next.medianSecFromPrev)} (median)`, `, en ${seconds(next.medianSecFromPrev)} (mediana)`)}
                </span>
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
};

/** Who counts, how long they have and how the result is split, as one sentence. */
const Options = ({ saved, setSaved }: { saved: Saved; setSaved: (saved: Saved) => void }) => {
  const entry = (
    <select
      value={saved.mode ?? "closed"}
      aria-label={tr("Entry", "Entrada")}
      onChange={(e) => setSaved({ ...saved, mode: e.target.value as FunnelMode })}
    >
      <option value="closed">{tr("at step 1", "en el paso 1")}</option>
      <option value="open">{tr("at any step", "en cualquier paso")}</option>
    </select>
  );
  const hours = (
    <input
      type="number"
      className="explore-number"
      min={1}
      max={2160}
      value={saved.windowHours}
      aria-label={tr("Window, in hours", "Ventana, en horas")}
      onChange={(e) => setSaved({ ...saved, windowHours: Number(e.target.value) || 24 })}
    />
  );
  const split = (
    <select
      value={saved.breakdown ?? ""}
      aria-label={tr("Breakdown", "Desglose")}
      onChange={(e) => setSaved({ ...saved, breakdown: e.target.value as FunnelBreakdownBy | "" })}
    >
      <option value="">{tr("no breakdown", "sin desglose")}</option>
      <option value="platform">{tr("a breakdown by platform", "con desglose por plataforma")}</option>
      <option value="app_version">{tr("a breakdown by app version", "con desglose por versión de la app")}</option>
    </select>
  );
  return locale === "es" ? (
    <div className="explore-sentence">
      <span>Cuenta a quienes empiezan</span> {entry} <span>y llegan al final en</span> {hours} <span>horas,</span> {split}
    </div>
  ) : (
    <div className="explore-sentence">
      <span>Count users who start</span> {entry} <span>and finish within</span> {hours} <span>hours, with</span> {split}
    </div>
  );
};

export const FunnelsTab = ({ app, days }: TabProps) => {
  const events = useApi<{ track: EventStat[]; screen: EventStat[] }>(`/api/apps/${app.id}/events?days=90`);
  const [saved, setSaved] = useStored<Saved>(`pulso:funnel:${app.id}`, { steps: ["", ""], windowHours: 24 });
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const ready = isReady(saved);
  const [open, setOpen] = useState(!ready);
  const summary = useRef<HTMLElement>(null);
  const names = [...new Set([...(events.data?.track ?? []), ...(events.data?.screen ?? [])].map((e) => e.name))].sort();
  const steps = saved.steps;

  const run = async () => {
    if (!ready) return false;
    setLoading(true);
    setError(null);
    const body = {
      steps: steps.map((s, i) => {
        const where = whereOf(saved, i);
        return where.length > 0 ? { event: s, where: where.map(filterBody) } : s;
      }),
      days,
      windowHours: saved.windowHours,
      ...(saved.mode === "open" ? { mode: saved.mode } : {}),
    };
    try {
      const [reached, split] = await Promise.all([
        api<FunnelStep[]>(`/api/apps/${app.id}/funnel`, { method: "POST", body }),
        saved.breakdown
          ? api<FunnelBreakdown>(`/api/apps/${app.id}/funnel/breakdown`, {
              method: "POST",
              body: { ...body, by: saved.breakdown },
            })
          : null,
      ]);
      setResult({ steps: reached, split, range: lastDays(days), of: saved });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setLoading(false);
    }
  };
  // The saved funnel is calculated on arrival and again when the range changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void run(), [days, app.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!(await run())) return;
    // The form folds away under the button that had the focus, so the focus goes to what opens it again.
    setOpen(false);
    summary.current?.focus();
  };
  const setStep = (i: number, v: string) =>
    setSaved({
      ...saved,
      steps: steps.map((s, j) => (j === i ? v : s)),
      // Property names belong to an event: a new event starts without filters.
      where: steps.map((s, j) => (j === i && s !== v ? [] : whereOf(saved, j))),
    });
  const setWhere = (i: number, filters: PropertyFilter[]) =>
    setSaved({ ...saved, where: steps.map((_, j) => (j === i ? filters : whereOf(saved, j))) });
  const removeStep = (i: number) =>
    setSaved({
      ...saved,
      steps: steps.filter((_, j) => j !== i),
      where: steps.map((_, j) => whereOf(saved, j)).filter((_, j) => j !== i),
    });

  const stepLabel = (i: number) => `${tr("Step ", "Paso ")}${i + 1}`;
  const title = tr("Conversion", "Conversión");
  const split = result?.split;
  type Segment = FunnelBreakdown["segments"][number];
  const segmentColumns: Column<Segment>[] = split
    ? [
        {
          key: "v",
          label: tr("Segment", "Segmento"),
          render: (r) => segmentLabel(split.by, r.value),
          value: (r) => r.value,
        },
        { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
        ...result.steps.slice(1).map((s, k) => ({
          key: `s${k + 1}`,
          label: `${k + 2}. ${s.name}`,
          num: true,
          render: (r: Segment) => pct(r.steps[k + 1]?.conversion),
          csvLabel: ratioHeader(`${k + 2}. ${s.name}`),
          value: (r: Segment) => r.steps[k + 1]?.conversion,
        })),
      ]
    : [];
  const stale = result !== null && result.of !== saved && JSON.stringify(result.of) !== JSON.stringify(saved);

  return (
    <div className="stack">
      <div className={loading && result ? "loading" : undefined}>
        <Section
          title={title}
          note={
            result &&
            (result.of.mode === "open"
              ? tr(
                  `of everyone who entered at some step and went on within ${result.of.windowHours} hours`,
                  `de quienes entraron en algún paso y siguieron en ${result.of.windowHours} horas`,
                )
              : tr(
                  `of everyone who reached step 1, within ${result.of.windowHours} hours`,
                  `de quienes llegaron al paso 1, en ${result.of.windowHours} horas`,
                ))
          }
          table={result && <DataTable rows={result.steps} columns={stepColumns} />}
          tools={
            result && (
              <CsvButton
                report="funnel"
                title={title}
                columns={stepColumns}
                rows={result.steps}
                range={result.range}
                disabled={loading}
              />
            )
          }
        >
          {error && (
            <div className="error-box" role="alert">
              {error}{" "}
              <button type="button" onClick={() => void run()}>
                {tr("Retry", "Reintentar")}
              </button>
            </div>
          )}
          {result ? (
            <Steps steps={result.steps} of={result.of} />
          ) : loading ? (
            <Loading rows={3} />
          ) : (
            !error && (
              <div className="empty">
                <p>{tr("No funnel yet.", "Todavía no hay ningún embudo.")}</p>
                <p>
                  {tr(
                    "A funnel shows how many people go from one step to the next, and where they leave. Choose at least two steps below.",
                    "Un embudo muestra cuántas personas pasan de un paso al siguiente y dónde se van. Elige al menos dos pasos abajo.",
                  )}
                </p>
              </div>
            )
          )}
        </Section>
      </div>
      <details className="explore-fold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary ref={summary}>{result ? tr("Edit funnel", "Editar embudo") : tr("Define funnel", "Definir embudo")}</summary>
        <form className="card explore-panel explore-rules" onSubmit={submit}>
          {steps.map((s, i) => (
            <div className="explore-rule" key={i}>
              <span className="explore-rule-name">{stepLabel(i)}</span>
              <select value={s} onChange={(e) => setStep(i, e.target.value)} aria-label={stepLabel(i)}>
                <option value="">{tr("Select an event…", "Elige un evento…")}</option>
                {/* A saved event stays selected while the list loads, and after it stops arriving. */}
                {[...(s && !names.includes(s) ? [s] : []), ...names].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
              <FilterEditor
                appId={app.id}
                event={s}
                filters={whereOf(saved, i)}
                onChange={(f) => setWhere(i, f)}
                label={stepLabel(i)}
              />
              {steps.length > 2 && (
                <button
                  type="button"
                  className="quiet"
                  onClick={() => removeStep(i)}
                  aria-label={`${tr("Remove step", "Quitar paso")} ${i + 1}`}
                >
                  {tr("Remove step", "Quitar paso")}
                </button>
              )}
            </div>
          ))}
          <div>
            <button
              type="button"
              disabled={steps.length >= MAX_STEPS}
              onClick={() => setSaved({ ...saved, steps: [...steps, ""] })}
            >
              {tr("Add step", "Añadir paso")}
            </button>
          </div>
          <Options saved={saved} setSaved={setSaved} />
          <div className="row">
            <button type="submit" className="primary" disabled={!ready || loading}>
              {tr("Calculate", "Calcular")}
            </button>
            {stale && (
              <span className="sub">
                {tr("The result above is from before these changes.", "El resultado de arriba es anterior a estos cambios.")}
              </span>
            )}
          </div>
        </form>
      </details>
      {result && split && (
        <div className={loading ? "loading" : undefined} data-testid="funnel-breakdown">
          <Section
            title={
              split.by === "platform"
                ? tr("Conversion by platform", "Conversión por plataforma")
                : tr("Conversion by app version", "Conversión por versión de la app")
            }
            note={tr("as of the entry event", "según el evento de entrada")}
            tools={
              <CsvButton
                report="funnel-breakdown"
                title={tr("Funnel breakdown", "Desglose del embudo")}
                columns={segmentColumns}
                rows={split.segments}
                range={result.range}
                disabled={loading}
              />
            }
          >
            <DataTable rows={split.segments} columns={segmentColumns} />
            {split.omitted > 0 && (
              <p className="muted small">
                {tr(
                  `${split.omitted} smaller segments are not shown.`,
                  `No se muestran ${split.omitted} segmentos más pequeños.`,
                )}
              </p>
            )}
          </Section>
        </div>
      )}
      <PathsCard appId={app.id} days={days} names={names} />
      <Definitions metrics={["funnel", "funnelOpen", "funnelTime", "funnelFilters", "funnelBreakdown", "paths"]} />
    </div>
  );
};
