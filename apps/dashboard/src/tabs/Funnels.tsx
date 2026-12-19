import { useEffect, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { api, type EventStat, type FunnelStep } from "../api.ts";
import { ChartCard } from "../charts.tsx";
import { int, pct, seconds } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";

export const FunnelsTab = ({ app, days }: TabProps) => {
  const events = useApi<{ track: EventStat[]; screen: EventStat[] }>(`/api/apps/${app.id}/events?days=90`);
  const [saved, setSaved] = useStored<{ steps: string[]; windowHours: number }>(`pulso:funnel:${app.id}`, { steps: ["", ""], windowHours: 24 });
  const [result, setResult] = useState<FunnelStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const names = [...new Set([...(events.data?.track ?? []), ...(events.data?.screen ?? [])].map((e) => e.name))].sort();
  const steps = saved.steps;
  const valid = steps.filter(Boolean).length >= 2 && steps.every(Boolean);

  const run = async () => {
    if (!valid) return;
    setLoading(true);
    setError(null);
    try {
      setResult(await api<FunnelStep[]>(`/api/apps/${app.id}/funnel`, { method: "POST", body: { steps, days, windowHours: saved.windowHours } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };
  // Recalcula el embudo guardado al entrar o al cambiar el rango.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void run(), [days, app.id]);

  const setStep = (i: number, v: string) => setSaved({ ...saved, steps: steps.map((s, j) => (j === i ? v : s)) });
  const first = result?.[0]?.users ?? 0;

  return (
    <div className="stack">
      <section className="card stack">
        <h2>Definir embudo</h2>
        {steps.map((s, i) => (
          <div className="row" key={i}>
            <span className="muted" style={{ width: 54 }}>
              Paso {i + 1}
            </span>
            <select value={s} onChange={(e) => setStep(i, e.target.value)} aria-label={`Paso ${i + 1}`}>
              <option value="">Elige un evento…</option>
              {names.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            {steps.length > 2 && (
              <button type="button" onClick={() => setSaved({ ...saved, steps: steps.filter((_, j) => j !== i) })} aria-label="Quitar paso">
                Quitar
              </button>
            )}
          </div>
        ))}
        <div className="row">
          <button type="button" disabled={steps.length >= 10} onClick={() => setSaved({ ...saved, steps: [...steps, ""] })}>
            Añadir paso
          </button>
          <label className="row">
            <span className="muted">Ventana</span>
            <input
              type="number"
              min={1}
              max={2160}
              value={saved.windowHours}
              onChange={(e) => setSaved({ ...saved, windowHours: Number(e.target.value) || 24 })}
              style={{ width: 80 }}
            />
            <span className="muted">horas</span>
          </label>
          <button className="primary" disabled={!valid || loading} onClick={run}>
            Calcular
          </button>
        </div>
        {error && <div className="error-box">{error}</div>}
      </section>
      {result && (
        <div className={loading ? "loading" : undefined}>
          <ChartCard
            title="Conversión"
            subtitle={`últimos ${days} días · ventana ${saved.windowHours} h`}
            table={{
              rows: result,
              columns: [
                { key: "n", label: "Paso", render: (r) => r.name },
                { key: "u", label: "Usuarios", num: true, render: (r) => int(r.users) },
                { key: "c", label: "Conversión total", num: true, render: (r) => pct(r.conversion) },
                { key: "s", label: "Desde el paso anterior", num: true, render: (r) => pct(r.stepConversion) },
                { key: "t", label: "Tiempo mediano", num: true, render: (r) => seconds(r.medianSecFromPrev) },
              ],
            }}
          >
            <div className="barlist">
              {result.map((s, i) => (
                <div className="bar-row" key={i} tabIndex={0} title={`${s.name}: ${int(s.users)} usuarios`}>
                  <span className="name">
                    {i + 1}. {s.name}
                  </span>
                  <span className="bar-track">
                    <span className="bar" style={{ width: `${first ? Math.max((s.users / first) * 70, 0.5) : 0.5}%` }} />
                    <span className="bar-value">
                      {int(s.users)} · {pct(s.conversion)}
                      {i > 0 && <span className="muted"> · paso {pct(s.stepConversion)} · {seconds(s.medianSecFromPrev)}</span>}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </ChartCard>
        </div>
      )}
    </div>
  );
};
