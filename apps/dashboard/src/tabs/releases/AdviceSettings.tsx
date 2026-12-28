// The thresholds behind the recommendations of an app.
import { type FormEvent, useId, useState } from "react";
import {
  api,
  type EventStep,
  type MetricLimit,
  type RecommendationMetric,
  type RecommendationSettings,
  type ReleaseRecommendations,
} from "../../api.ts";
import { DataTable } from "../../charts.tsx";
import { tr } from "../../locale.ts";
import { useFormFocus } from "../Settings.tsx";
import { filterReady } from "../PropertyFilters.tsx";
import { LIMITS, METRIC_NAMES } from "./advice-text.ts";
import { EventRule } from "./CompareForm.tsx";
import { eventStep, NO_STEP, type Step } from "./draft.ts";

type Metrics = RecommendationSettings["metrics"];
const POINTS: readonly string[] = ["crashes", "errors"];
const stepOf = (step: EventStep | undefined): Step =>
  step === undefined ? NO_STEP : typeof step === "string" ? { event: step, where: [] } : step;
/** Percentages as people write them, without the noise of 0.005 * 100. */
const percent = (n: number) => Number((n * 100).toFixed(4));

export const AdviceSettings = ({
  appId,
  settings,
  names,
  onDone,
  onCancel,
}: {
  appId: string;
  settings: RecommendationSettings;
  /** Events of the app. */
  names: string[];
  onDone: () => void;
  onCancel: () => void;
}) => {
  const [draft, setDraft] = useState(settings);
  const [goals, setGoals] = useState({ conversion: stepOf(settings.conversion), activation: stepOf(settings.activation) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useFormFocus();
  const title = useId();
  const set = (next: Partial<RecommendationSettings>) => setDraft((d) => ({ ...d, ...next }));
  const setMetric = (metric: RecommendationMetric, next: Partial<Metrics[RecommendationMetric]>) =>
    setDraft((d) => ({ ...d, metrics: { ...d.metrics, [metric]: { ...d.metrics[metric], ...next } } }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (![goals.conversion, goals.activation].every((step) => step.where.every(filterReady))) {
      setError(tr("Complete or remove the unfinished filters.", "Completa o quita los filtros sin terminar."));
      return;
    }
    setBusy(true);
    setError(null);
    const { conversion: _c, activation: _a, ...others } = draft;
    const body = {
      ...others,
      ...(goals.conversion.event ? { conversion: eventStep(goals.conversion) } : {}),
      ...(goals.activation.event ? { activation: eventStep(goals.activation) } : {}),
    };
    try {
      const path = `/api/apps/${encodeURIComponent(appId)}/release-recommendations/settings`;
      await api<ReleaseRecommendations["settings"]>(path, { method: "PUT", body });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const number = (label: string, key: "evaluationDays" | "minUsers" | "minHours" | "followUpHours", min: number, max: number) => (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        required
        min={min}
        max={max}
        value={draft[key] || ""}
        onChange={(e) => set({ [key]: Number(e.target.value) })}
      />
    </label>
  );
  const share = (label: string, key: "minCoverage" | "maxSharedUsers", min: number) => (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        required
        min={min}
        max={100}
        step="any"
        value={percent(draft[key])}
        onChange={(e) => set({ [key]: Number(e.target.value) / 100 })}
      />
    </label>
  );

  return (
    <form ref={form} className="set-form advice-settings" aria-labelledby={title} onSubmit={(e) => void submit(e)}>
      <h2 id={title}>{tr("When to recommend what", "Cuándo recomendar qué")}</h2>
      <p className="sub">
        {tr(
          "Changing this during a rollout changes its checks and its answer. The audit log keeps the earlier values.",
          "Cambiar esto durante una distribución cambia sus revisiones y su respuesta. El registro de auditoría guarda los valores anteriores.",
        )}
      </p>
      <div className="compare-fields">
        {number(tr("Evaluate each release for (days)", "Evaluar cada versión durante (días)"), "evaluationDays", 1, 30)}
        {number(tr("People on each side, at least", "Personas por lado, como mínimo"), "minUsers", 100, 1_000_000)}
        {number(tr("Hours before “Continue”, at least", "Horas antes de «Continuar», como mínimo"), "minHours", 1, 336)}
        {share(
          tr("Records with a known release, at least (%)", "Registros con versión conocida, como mínimo (%)"),
          "minCoverage",
          50,
        )}
        {share(tr("People who ran both, at most (%)", "Personas que usaron ambas, como máximo (%)"), "maxSharedUsers", 0)}
        {number(tr("Follow each person for (hours)", "Seguir a cada persona (horas)"), "followUpHours", 1, 168)}
      </div>
      {(["conversion", "activation"] as const).map((goal) => (
        <EventRule
          key={goal}
          appId={appId}
          label={METRIC_NAMES[goal]}
          none={tr("Do not measure", "No medir")}
          names={names}
          step={goals[goal]}
          onChange={(step) => setGoals((g) => ({ ...g, [goal]: step }))}
        />
      ))}
      <DataTable
        rows={Object.keys(METRIC_NAMES) as RecommendationMetric[]}
        columns={[
          {
            key: "metric",
            label: tr("Metric", "Métrica"),
            render: (m) => (
              <label className="choice">
                <input
                  type="checkbox"
                  checked={draft.metrics[m].enabled}
                  onChange={(e) => setMetric(m, { enabled: e.target.checked })}
                />
                <span>{METRIC_NAMES[m]}</span>
              </label>
            ),
          },
          {
            key: "margin",
            label: tr("Worsening that matters", "Empeoramiento que importa"),
            render: (m) => (
              <span className="set-unit">
                <input
                  className="advice-number"
                  type="number"
                  required
                  min={0.01}
                  max={POINTS.includes(m) ? 50 : 500}
                  step="any"
                  disabled={!draft.metrics[m].enabled}
                  aria-label={tr(`Margin: ${METRIC_NAMES[m]}`, `Margen: ${METRIC_NAMES[m]}`)}
                  value={percent(draft.metrics[m].margin) || ""}
                  onChange={(e) => setMetric(m, { margin: Number(e.target.value) / 100 })}
                />{" "}
                {POINTS.includes(m) ? tr("points", "puntos") : tr("% of the baseline", "% de la referencia")}
              </span>
            ),
          },
          {
            key: "action",
            label: tr("At most, recommend to", "Como máximo, recomendar"),
            render: (m) => (
              <select
                disabled={!draft.metrics[m].enabled}
                aria-label={tr(`Strongest action: ${METRIC_NAMES[m]}`, `Acción máxima: ${METRIC_NAMES[m]}`)}
                value={draft.metrics[m].action}
                onChange={(e) => setMetric(m, { action: e.target.value as MetricLimit })}
              >
                {(Object.keys(LIMITS) as MetricLimit[]).map((limit) => (
                  <option key={limit} value={limit}>
                    {LIMITS[limit]}
                  </option>
                ))}
              </select>
            ),
          },
          {
            key: "required",
            label: tr("Needed to continue", "Necesaria para continuar"),
            render: (m) => (
              <input
                type="checkbox"
                disabled={!draft.metrics[m].enabled}
                aria-label={tr(`Needed to continue: ${METRIC_NAMES[m]}`, `Necesaria para continuar: ${METRIC_NAMES[m]}`)}
                checked={draft.metrics[m].required}
                onChange={(e) => setMetric(m, { required: e.target.checked })}
              />
            ),
          },
        ]}
      />
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button className="primary" aria-disabled={busy} disabled={busy}>
          {busy ? tr("Saving…", "Guardando…") : tr("Save", "Guardar")}
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};
