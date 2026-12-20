import { tr, decimal } from "../locale.ts";
import { useState } from "react";
import { useApi } from "../hooks.ts";
import { money } from "../format.ts";
import type { TabProps } from "../AppView.tsx";
import { Definitions } from "../definitions.tsx";

type Comparison = {
  control: string;
  difference: number;
  low: number;
  high: number;
  relativeLift: number | null;
  significant: boolean;
  lowSample: boolean;
  arpuDifference: number;
  arpuLow: number;
  arpuHigh: number;
};
export type ExperimentResult = {
  variant: string;
  users: number;
  converted: number;
  rate: number;
  low: number;
  high: number;
  revenue: number;
  arpu: number;
  crossovers?: number;
  isControl?: boolean;
  vsControl?: Comparison | null;
};
const pct = (x: number) => decimal(100 * x, 1) + "%";
const pp = (x: number) => (x > 0 ? "+" : "") + decimal(x * 100, 2);

function VersusControl({ variant, c }: { variant: string; c: Comparison }) {
  const winner = c.low > 0 ? variant : c.high < 0 ? c.control : null;
  return (
    <div className="stack" data-testid={`versus-${variant}`}>
      <strong>
        {variant} {tr("vs.", "frente a")} {c.control} · {pp(c.difference)} {tr("percentage points", "puntos porcentuales")}
        {c.relativeLift !== null && ` (${c.relativeLift > 0 ? "+" : ""}${pct(c.relativeLift)} ${tr("relative", "relativo")})`}
      </strong>
      <div>
        {tr("95% Newcombe CI of the difference: ", "IC 95 % de Newcombe de la diferencia: ")}[{pp(c.low)}, {pp(c.high)}]{" "}
        {tr("points.", "puntos.")} {tr("Revenue per user: ", "Ingresos por usuario: ")}
        {money(c.arpuDifference)} [{money(c.arpuLow)}, {money(c.arpuHigh)}].
      </div>
      {c.lowSample && (
        <p className="muted">
          {tr(
            "Low sample: an arm has fewer than 100 users, so the interval is still wide.",
            "Muestra baja: un grupo tiene menos de 100 usuarios y el intervalo aún es amplio.",
          )}
        </p>
      )}
      <p>
        {winner
          ? tr("The difference favors ", "La diferencia favorece a ") + winner + "."
          : tr(
              "The interval includes zero. There is no clear difference yet.",
              "El intervalo incluye cero. Aún no se distingue una diferencia.",
            )}
      </p>
    </div>
  );
}

export function ExperimentsTab({ app, days }: TabProps) {
  const [query, setQuery] = useState("");
  const { data, error } = useApi<ExperimentResult[]>(query ? `/api/apps/${app.id}/experiments?days=${days}&${query}` : null);
  const comparisons = (data ?? []).filter((r) => r.vsControl);
  const crossovers = (data ?? []).reduce((sum, r) => sum + (r.crossovers ?? 0), 0);
  return (
    <section className="stack card">
      <h2>{tr("A/B experiments", "Experimentos A/B")}</h2>
      <p>
        {tr(
          "Set the traffic split in Flags. Conversions and production revenue count from each user’s first exposure in the run. Without a run start, the first exposure ever must fall within the selected period. When you reuse a flag key, set the run start so earlier participants join the new run.",
          "Configura un reparto en Flags. Se atribuyen las conversiones y los ingresos de producción desde la primera exposición de cada usuario en la ejecución. Sin inicio de ejecución, la primera exposición debe caer en el período elegido. Si reutilizas una clave, indica el inicio para que los participantes anteriores entren en la nueva ejecución.",
        )}
      </p>
      <form
        className="row"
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
        <input name="key" aria-label="Flag" placeholder="paywall_v2" required />
        <input
          name="goal"
          aria-label={tr("Conversion event", "Evento de conversión")}
          placeholder="purchase_completed"
          required
        />
        <input name="control" aria-label={tr("Control variant", "Variante de control")} placeholder="control" />
        <label className="row">
          <span className="muted">{tr("Run start", "Inicio")}</span>
          <input name="start" type="datetime-local" aria-label={tr("Run start", "Inicio de la ejecución")} />
        </label>
        <label className="row">
          <span className="muted">{tr("Run end", "Fin")}</span>
          <input name="end" type="datetime-local" aria-label={tr("Run end", "Fin de la ejecución")} />
        </label>
        <label className="row">
          <span className="muted">{tr("Window", "Ventana")}</span>
          <input
            name="windowHours"
            type="number"
            min={1}
            max={8760}
            style={{ width: 80 }}
            aria-label={tr("Conversion window in hours", "Ventana de conversión en horas")}
          />
          <span className="muted">{tr("hours", "horas")}</span>
        </label>
        <button className="primary">{tr("Compare", "Comparar")}</button>
      </form>
      {error && <div className="error-box">{error}</div>}
      {data?.length === 0 && <p>{tr("No exposures in this period.", "Sin exposiciones para este período.")}</p>}
      {data?.map((r) => (
        <article key={r.variant} className="stack">
          <h3>
            {r.variant}
            {r.isControl && ` (${tr("control", "control")})`} · {pct(r.rate)}
          </h3>
          <meter min={0} max={1} value={r.rate} style={{ width: "100%" }} />
          <div>
            {r.converted} {tr("of", "de")} {r.users} {tr("users · 95% Wilson CI", "usuarios · IC 95 % de Wilson")} {pct(r.low)} –{" "}
            {pct(r.high)}
          </div>
          <div>
            {money(r.revenue)} {tr("net ·", "netos ·")} {money(r.arpu)} {tr("per user", "por usuario")}
          </div>
        </article>
      ))}
      {comparisons.map((r) => (
        <VersusControl key={r.variant} variant={r.variant} c={r.vsControl as Comparison} />
      ))}
      {crossovers > 0 && (
        <p className="muted">
          {crossovers}{" "}
          {tr(
            "users later saw another variant. They stay in their first variant; check the assignment if this number is large.",
            "usuarios vieron después otra variante. Se quedan en la primera; revisa la asignación si la cifra es alta.",
          )}
        </p>
      )}
      {comparisons.length > 0 && (
        <p className="muted">
          {tr(
            "Evaluate the result at the planned end date. Intervals assume random assignment, a fixed horizon and no correction for repeated looks or several variants.",
            "Interpreta el resultado al terminar el período previsto. Los intervalos suponen asignación aleatoria, horizonte fijo y ninguna corrección por revisiones repetidas o varias variantes.",
          )}
        </p>
      )}
      <Definitions inline metrics={["experimentConversion", "experimentDifference"]} />
    </section>
  );
}
