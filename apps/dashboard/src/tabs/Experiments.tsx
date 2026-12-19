import { tr, decimal } from "../locale.ts";
import { useState } from "react";
import { useApi } from "../hooks.ts";
import { money } from "../format.ts";
import type { TabProps } from "../AppView.tsx";
type Result = {
  variant: string;
  users: number;
  converted: number;
  rate: number;
  low: number;
  high: number;
  revenue: number;
  arpu: number;
};
const pct = (x: number) => decimal(100 * x, 1) + "%";
function Difference({ a, b }: { a: Result; b: Result }) {
  // Newcombe, método 10, para dos proporciones independientes con intervalos de Wilson.
  const delta = b.rate - a.rate;
  const low = delta - Math.hypot(b.rate - b.low, a.high - a.rate);
  const high = delta + Math.hypot(b.high - b.rate, a.rate - a.low);
  const pp = (x: number) => decimal(x * 100, 2);
  return (
    <div className="stack">
      <strong>
        {b.variant} {tr("vs.", "frente a")} {a.variant} · {pp(delta)} {tr("percentage points", "puntos porcentuales")}
      </strong>
      <div>
        {tr("95% Newcombe CI [", "IC 95 % de Newcombe [")}
        {pp(low)}, {pp(high)}
        {tr("] points.", "] puntos.")}
      </div>
      <p>
        {low > 0 || high < 0
          ? tr("The difference favors ", "La diferencia favorece a ") + (low > 0 ? b.variant : a.variant) + "."
          : tr(
              "The interval includes zero. There is no clear improvement yet.",
              "El intervalo incluye cero. Aún no se distingue una mejora.",
            )}{" "}
        {tr(
          "Evaluate the result at the planned end date. This interval assumes random assignment and no interim testing.",
          "Interpreta el resultado al terminar el período previsto, con asignación aleatoria y sin revisiones secuenciales.",
        )}
      </p>
    </div>
  );
}

export function ExperimentsTab({ app, days }: TabProps) {
  const [query, setQuery] = useState("");
  const { data, error } = useApi<Result[]>(query ? `/api/apps/${app.id}/experiments?days=${days}&${query}` : null);
  return (
    <section className="stack card">
      <h2>{tr("A/B experiments", "Experimentos A/B")}</h2>
      <p>
        {tr(
          "Set the traffic split in Flags. Conversions and production revenue count from each user’s first exposure if it falls within the selected period.",
          "Configura un reparto en Flags. Se atribuyen las conversiones y los ingresos de producción desde la primera exposición por usuario, si ocurrió en el período elegido.",
        )}
      </p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setQuery(
            new URLSearchParams({
              key: (form.get("key") as string | null) ?? "",
              goal: (form.get("goal") as string | null) ?? "",
            }).toString(),
          );
        }}
      >
        <input name="key" aria-label="Flag" placeholder="paywall_v2" required />
        <input
          name="goal"
          aria-label={tr("Conversion event", "Evento de conversión")}
          placeholder="purchase_completed"
          required
        />
        <button className="primary">{tr("Compare", "Comparar")}</button>
      </form>
      {error && <div className="error-box">{error}</div>}
      {data?.length === 0 && <p>{tr("No exposures in this period.", "Sin exposiciones para este período.")}</p>}
      {data?.map((r) => (
        <article key={r.variant} className="stack">
          <h3>
            {r.variant} · {pct(r.rate)}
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
      {data?.length === 2 && <Difference a={data[0]!} b={data[1]!} />}
    </section>
  );
}
