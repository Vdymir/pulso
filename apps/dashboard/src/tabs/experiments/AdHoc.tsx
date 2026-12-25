// A comparison of the variants of a flag, without a saved experiment.
import { useState } from "react";
import type { ExperimentArm } from "../../api.ts";
import type { TabProps } from "../../AppView.tsx";
import { type Column, DataTable } from "../../charts.tsx";
import { CsvButton, ratioHeader, usdHeader } from "../../CsvButton.tsx";
import { Definitions } from "../../definitions.tsx";
import { int, money, pct } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading } from "../../section.tsx";
import { VariantName } from "./Guardrails.tsx";
import { type ExperimentResult, Problem } from "./common.tsx";
import { comparedArms, intervalScale, VersusControl } from "./intervals.tsx";

const comparisonColumns: Column<ExperimentArm>[] = [
  {
    key: "variant",
    label: tr("Variant", "Variante"),
    render: (a) => <VariantName name={a.variant} control={a.isControl ?? false} />,
    value: (a) => a.variant,
    extra: [{ label: tr("Control", "Control"), value: (a) => a.isControl ?? false }],
  },
  {
    key: "converted",
    label: tr("Converted", "Convertidos"),
    num: true,
    render: (a) => int(a.converted),
    value: (a) => a.converted,
  },
  { key: "users", label: tr("Users", "Usuarios"), num: true, render: (a) => int(a.users), value: (a) => a.users },
  {
    key: "rate",
    label: tr("Conversion (95% interval)", "Conversión (intervalo del 95 %)"),
    num: true,
    render: (a) => tr(`${pct(a.rate)} (${pct(a.low)} to ${pct(a.high)})`, `${pct(a.rate)} (de ${pct(a.low)} a ${pct(a.high)})`),
    csvLabel: ratioHeader(tr("Conversion", "Conversión")),
    value: (a) => a.rate,
    extra: [
      { label: ratioHeader(tr("Conversion CI 95% low", "Conversión IC 95 % inferior")), value: (a) => a.low },
      { label: ratioHeader(tr("Conversion CI 95% high", "Conversión IC 95 % superior")), value: (a) => a.high },
    ],
  },
  {
    key: "revenue",
    label: tr("Net revenue", "Ingresos netos"),
    num: true,
    csvLabel: usdHeader(tr("Net revenue", "Ingresos netos")),
    render: (a) => money(a.revenue),
    value: (a) => a.revenue,
  },
  {
    key: "arpu",
    label: tr("Revenue per user", "Ingresos por usuario"),
    num: true,
    csvLabel: usdHeader(tr("Revenue per user", "Ingresos por usuario")),
    render: (a) => money(a.arpu),
    value: (a) => a.arpu,
  },
];

export const AdHoc = ({ app, days }: Pick<TabProps, "app" | "days">) => {
  const [query, setQuery] = useState("");
  const { data, error, loading, reload } = useApi<ExperimentResult[]>(
    query ? `/api/apps/${app.id}/experiments?days=${days}&${query}` : null,
  );
  const comparisons = comparedArms(data ?? []);
  const scale = intervalScale(comparisons.map((r) => r.vsControl));
  const crossovers = (data ?? []).reduce((sum, r) => sum + (r.crossovers ?? 0), 0);
  return (
    <details className="sec experiment-compare">
      <summary>
        <h2>{tr("Compare any two groups", "Comparar dos grupos cualesquiera")}</h2>
      </summary>
      <p className="explore-prose">
        {tr(
          "Compare any flag without saving an experiment. Conversions and production revenue count from each user’s first exposure in the run. Without a run start, the first exposure ever must fall within the selected period. When you reuse a flag key, set the run start so earlier participants join the new run.",
          "Compara cualquier flag sin guardar un experimento. Se atribuyen las conversiones y los ingresos de producción desde la primera exposición de cada usuario en la ejecución. Sin inicio de ejecución, la primera exposición debe caer en el período elegido. Si reutilizas una clave, indica el inicio para que los participantes anteriores entren en la nueva ejecución.",
        )}
      </p>
      <form
        className="experiment-compare-form"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const field = (name: string) => ((form.get(name) as string | null) ?? "").trim();
          const params = new URLSearchParams({ key: field("key"), goal: field("goal") });
          for (const name of ["start", "end"]) {
            const value = field(name);
            if (value) params.set(name, new Date(value).toISOString());
          }
          if (field("windowHours")) params.set("windowHours", field("windowHours"));
          if (field("control")) params.set("control", field("control"));
          setQuery(params.toString());
        }}
      >
        <label className="field">
          <span>Flag</span>
          <input name="key" placeholder="paywall_v2" required />
        </label>
        <label className="field">
          <span>{tr("Conversion event", "Evento de conversión")}</span>
          <input name="goal" placeholder="purchase_completed" required />
        </label>
        <label className="field">
          <span>{tr("Control variant", "Variante de control")}</span>
          <input name="control" placeholder="control" />
        </label>
        <label className="field">
          <span>{tr("Run start", "Inicio de la ejecución")}</span>
          <input name="start" type="datetime-local" />
        </label>
        <label className="field">
          <span>{tr("Run end", "Fin de la ejecución")}</span>
          <input name="end" type="datetime-local" />
        </label>
        <label className="field">
          <span>{tr("Conversion window in hours", "Ventana de conversión en horas")}</span>
          <input name="windowHours" type="number" min={1} max={8760} />
        </label>
        <button className="primary">{tr("Compare", "Comparar")}</button>
      </form>
      {error && <Problem retry={reload}>{error}</Problem>}
      {query && !data && !error && <Loading rows={2} />}
      {data?.length === 0 && <p className="empty">{tr("No exposures in this period.", "Sin exposiciones para este período.")}</p>}
      {data && data.length > 0 && !error && (
        <div className={`stack${loading ? " loading" : ""}`}>
          <div className="tools experiment-tools">
            <CsvButton
              report={`comparison-${new URLSearchParams(query).get("key") ?? ""}`}
              title={tr("Quick comparison", "Comparación rápida")}
              columns={comparisonColumns}
              rows={data}
              disabled={loading}
            />
          </div>
          <DataTable rows={data} columns={comparisonColumns} />
          {comparisons.map((r) => (
            <VersusControl key={r.variant} variant={r.variant} c={r.vsControl} scale={scale} />
          ))}
          {crossovers > 0 && (
            <p className="sub">
              {crossovers}{" "}
              {tr(
                "users later saw another variant. They stay in their first variant; check the assignment if this number is large.",
                "usuarios vieron después otra variante. Se quedan en la primera; revisa la asignación si la cifra es alta.",
              )}
            </p>
          )}
          {comparisons.length > 0 && (
            <p className="sub explore-prose">
              {tr(
                "A quick comparison has no expected split and no verdict. Save an experiment to get the split check and a verdict that waits for mature data. Intervals assume random assignment, a fixed horizon and no correction for repeated looks or several variants.",
                "Una comparación rápida no tiene reparto esperado ni veredicto. Guarda un experimento para comprobar el reparto y obtener un veredicto que espera a tener datos suficientes. Los intervalos suponen asignación aleatoria, horizonte fijo y ninguna corrección por revisiones repetidas o varias variantes.",
              )}
            </p>
          )}
        </div>
      )}
      <Definitions inline metrics={["experimentConversion", "experimentDifference"]} />
    </details>
  );
};
