// Creates or edits a saved experiment.
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { api, type ExperimentStatus, type Flag, type SavedExperiment } from "../../api.ts";
import { go, useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { blankDraft, checkDraft, type Draft, draftOf, flagVariants } from "./draft.ts";
import { base, errorText, experimentPath, STATUS_LABEL } from "./common.tsx";

/** One question of the form: what it is about at the left, its fields at the right. */
const FormGroup = ({ title, help, children }: { title: string; help?: string; children: ReactNode }) => {
  const id = useId();
  return (
    <div className="explore-group" role="group" aria-labelledby={id}>
      <div>
        <h3 id={id}>{title}</h3>
        {help && <p className="sub">{help}</p>}
      </div>
      <div className="explore-group-fields">{children}</div>
    </div>
  );
};

export const ExperimentEditor = ({ appId, experiment }: { appId: string; experiment: SavedExperiment | null }) => {
  const [draft, setDraft] = useState<Draft>(() => (experiment ? draftOf(experiment) : blankDraft()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ problem: string; field?: string } | null>(null);
  const flags = useApi<Flag[]>(`/api/apps/${encodeURIComponent(appId)}/flags`);
  const form = useRef<HTMLFormElement>(null);
  const titleId = useId();
  const listId = useId();
  const errorId = useId();
  const update = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
  };
  const setVariant = (i: number, next: { name: string; weight: string } | null) =>
    update({
      variants: next === null ? draft.variants.filter((_, j) => j !== i) : draft.variants.map((v, j) => (j === i ? next : v)),
    });
  /** Picking a flag with a rollout fills in its split while the variants are still the blank ones. */
  const setKey = (key: string) => {
    const split = flagVariants(flags.data?.find((f) => f.key === key));
    const untouched = draft.variants.every((v, i) => v.name === (blankDraft().variants[i]?.name ?? ""));
    update(split && untouched && !experiment ? { key, variants: split, control: split[0]?.name ?? "" } : { key });
  };
  const fromFlag = flagVariants(flags.data?.find((f) => f.key === draft.key.trim()));
  /** What a field needs so that the error finds it. */
  const field = (name: string) => ({
    "data-field": name,
    ...(error?.field === name && { "aria-invalid": true, "aria-describedby": errorId }),
  });

  useEffect(() => {
    if (error?.field) form.current?.querySelector<HTMLElement>(`[data-field="${error.field}"]`)?.focus();
  }, [error]);

  const save = async () => {
    const checked = checkDraft(draft);
    if ("problem" in checked) return setError(checked);
    setBusy(true);
    try {
      const saved = await api<SavedExperiment>(experiment ? `${base(appId)}/${encodeURIComponent(experiment.id)}` : base(appId), {
        method: experiment ? "PUT" : "POST",
        body: checked.input,
      });
      go(experimentPath(appId, saved.id));
    } catch (err) {
      setError({ problem: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      ref={form}
      className="card explore-form"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      <h2 id={titleId}>{experiment ? tr("Edit experiment", "Editar experimento") : tr("New experiment", "Nuevo experimento")}</h2>

      <FormGroup title={tr("What you expect", "Qué esperas")}>
        <label className="field">
          <span>{tr("Name", "Nombre")}</span>
          <input
            {...field("name")}
            value={draft.name}
            maxLength={80}
            required
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
        <label className="field long">
          <span>{tr("Hypothesis (optional)", "Hipótesis (opcional)")}</span>
          <input
            value={draft.hypothesis}
            maxLength={1000}
            placeholder={tr("A cheaper first month gets more trials", "Un primer mes más barato consigue más pruebas")}
            onChange={(e) => update({ hypothesis: e.target.value })}
          />
        </label>
      </FormGroup>

      <FormGroup
        title={tr("Who takes part", "Quién participa")}
        help={tr(
          "Each variant is a flag value as the SDK records it. Weights are relative: 50 and 50 is an even split. The split check compares exposed users with these weights.",
          "Cada variante es un valor del flag tal como lo registra el SDK. Los pesos son relativos: 50 y 50 es un reparto igual. La comprobación del reparto compara los usuarios expuestos con estos pesos.",
        )}
      >
        <label className="field">
          <span>{tr("Flag key", "Clave del flag")}</span>
          <input
            {...field("key")}
            value={draft.key}
            list={listId}
            maxLength={80}
            required
            placeholder="paywall_v2"
            onChange={(e) => setKey(e.target.value)}
          />
          <datalist id={listId}>
            {flags.data?.map((f) => (
              <option key={f.key} value={f.key} />
            ))}
          </datalist>
        </label>
        {draft.variants.map((v, i) => (
          <div key={i} className="experiment-variant">
            <label className="field">
              <span>{tr(`Variant ${i + 1}`, `Variante ${i + 1}`)}</span>
              <input
                {...field(`variant-${i}`)}
                value={v.name}
                maxLength={200}
                onChange={(e) => setVariant(i, { ...v, name: e.target.value })}
              />
            </label>
            <label className="field experiment-weight">
              <span>{tr("Weight", "Peso")}</span>
              <input
                {...field(`weight-${i}`)}
                type="number"
                min={0}
                max={100}
                step="any"
                value={v.weight}
                onChange={(e) => setVariant(i, { ...v, weight: e.target.value })}
              />
            </label>
            <label className="choice">
              <input
                {...(i === 0 && field("control"))}
                type="radio"
                name="control"
                checked={draft.control === v.name && v.name !== ""}
                onChange={() => update({ control: v.name })}
              />
              <span>{tr("Control", "Control")}</span>
            </label>
            {draft.variants.length > 2 && (
              <button
                type="button"
                className="quiet"
                aria-label={tr(`Remove variant ${i + 1}`, `Quitar la variante ${i + 1}`)}
                onClick={() => setVariant(i, null)}
              >
                {tr("Remove", "Quitar")}
              </button>
            )}
          </div>
        ))}
        <div className="row">
          {draft.variants.length < 10 && (
            <button type="button" onClick={() => update({ variants: [...draft.variants, { name: "", weight: "50" }] })}>
              {tr("Add variant", "Añadir variante")}
            </button>
          )}
          {fromFlag && (
            <button type="button" onClick={() => update({ variants: fromFlag, control: fromFlag[0]?.name ?? "" })}>
              {tr("Use the flag's rollout", "Usar el reparto del flag")}
            </button>
          )}
        </div>
      </FormGroup>

      <FormGroup
        title={tr("How you measure it", "Cómo lo mides")}
        help={tr(
          "Pulso gives a result once every variant has enough users, the run has lasted enough days and its planned end has passed. Set that end before you look: stopping as soon as a difference shows up overstates it.",
          "Pulso da un resultado cuando cada variante tiene suficientes usuarios, la ejecución dura suficientes días y ha pasado su fin previsto. Fija ese fin antes de mirar: parar en cuanto aparece una diferencia la exagera.",
        )}
      >
        <label className="field">
          <span>{tr("Goal event", "Evento objetivo")}</span>
          <input
            {...field("goal")}
            value={draft.goal}
            maxLength={120}
            required
            placeholder="purchase_completed"
            onChange={(e) => update({ goal: e.target.value })}
          />
        </label>
        <label className="field">
          <span>{tr("Conversion window (hours, optional)", "Ventana de conversión (horas, opcional)")}</span>
          <input
            {...field("windowHours")}
            type="number"
            min={1}
            max={8760}
            value={draft.windowHours}
            onChange={(e) => update({ windowHours: e.target.value })}
          />
          <small>
            {tr(
              "How long after the first exposure a conversion still counts. Empty counts until the run ends.",
              "Cuánto tiempo después de la primera exposición cuenta una conversión. Vacío: hasta que acabe la ejecución.",
            )}
          </small>
        </label>
        <div className="experiment-dates">
          <label className="field">
            <span>{tr("Planned start (optional)", "Inicio previsto (opcional)")}</span>
            <input type="datetime-local" value={draft.start} onChange={(e) => update({ start: e.target.value })} />
          </label>
          <label className="field">
            <span>{tr("Planned end (optional)", "Fin previsto (opcional)")}</span>
            <input {...field("end")} type="datetime-local" value={draft.end} onChange={(e) => update({ end: e.target.value })} />
          </label>
        </div>
        <label className="field">
          <span>{tr("Status", "Estado")}</span>
          <select value={draft.status} onChange={(e) => update({ status: e.target.value as ExperimentStatus })}>
            {(["draft", "running", "stopped"] as const).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
          <small>
            {tr(
              "Without a planned start, the run starts when you set the status to running.",
              "Sin inicio previsto, la ejecución empieza cuando cambias el estado a en curso.",
            )}
          </small>
        </label>
      </FormGroup>

      <FormGroup
        title={tr("What must not get worse", "Qué no debe empeorar")}
        help={tr(
          "Guardrails are shown next to the conversion. A variant is flagged when it is significantly worse than the control.",
          "Las métricas de protección se muestran junto a la conversión. Se marca la variante que es significativamente peor que el control.",
        )}
      >
        <fieldset className="choices">
          <legend>{tr("Guardrails", "Métricas de protección")}</legend>
          {(
            [
              ["crashes", tr("Crash rate", "Tasa de cierres")],
              ["errors", tr("Non-fatal error rate", "Tasa de errores no fatales")],
              ["refunds", tr("Refund rate", "Tasa de reembolsos")],
            ] as const
          ).map(([id, label]) => (
            <label key={id} className="choice">
              <input
                type="checkbox"
                checked={draft.guardrails[id]}
                onChange={(e) => update({ guardrails: { ...draft.guardrails, [id]: e.target.checked } })}
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <label className="field">
          <span>{tr("Latency p75 of (comma-separated, optional)", "Latencia p75 de (separadas por comas, opcional)")}</span>
          <input
            {...field("latency")}
            value={draft.guardrails.latency}
            placeholder="app.start, screen.load"
            onChange={(e) => update({ guardrails: { ...draft.guardrails, latency: e.target.value } })}
          />
        </label>
      </FormGroup>

      {error && (
        <div className="error-box" role="alert" id={errorId}>
          {error.problem}
        </div>
      )}
      <div className="row">
        <button className="primary" aria-disabled={busy}>
          {busy
            ? tr("Saving…", "Guardando…")
            : experiment
              ? tr("Save experiment", "Guardar experimento")
              : tr("Create experiment", "Crear experimento")}
        </button>
        <button
          type="button"
          className="quiet"
          disabled={busy}
          onClick={() => go(experiment ? experimentPath(appId, experiment.id) : `/apps/${appId}/experiments`)}
        >
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};
