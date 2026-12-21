import { tr, decimal } from "../locale.ts";
import { useId, useState } from "react";
import { go, useApi } from "../hooks.ts";
import { date, int, money } from "../format.ts";
import type { TabProps } from "../AppView.tsx";
import { Definitions } from "../definitions.tsx";
import { Dialog } from "../Dialog.tsx";
import { type Column, DataTable } from "../charts.tsx";
import { CsvButton, ratioHeader, usdHeader } from "../CsvButton.tsx";
import { type DayRange, isoDay } from "../csv.ts";
import {
  api,
  type ExperimentArm,
  type ExperimentComparison,
  type ExperimentInput,
  type ExperimentResults,
  type ExperimentStatus,
  type Flag,
  type Guardrail,
  type GuardrailResult,
  type SavedExperiment,
  type VerdictReason,
} from "../api.ts";
import { useAccess } from "../session.tsx";

// The Experiments tab: saved experiments (list, editor and results with the SRM check and verdict) at
// #/apps/:appId/experiments[/new | /:id | /:id/edit], and the ad-hoc comparison of any flag below the list.

type Comparison = ExperimentComparison;
export type ExperimentResult = ExperimentArm;
const pct = (x: number) => decimal(100 * x, 1) + "%";
const pp = (x: number) => (x > 0 ? "+" : "") + decimal(x * 100, 2);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const base = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/experiments/saved`;
const experimentPath = (appId: string, id: string) => `/apps/${appId}/experiments/${encodeURIComponent(id)}`;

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

// ───────── Drafts ─────────

/** Editable experiment: every field as typed, converted and checked by `toInput`. */
export interface Draft {
  key: string;
  name: string;
  hypothesis: string;
  control: string;
  variants: { name: string; weight: string }[];
  goal: string;
  windowHours: string;
  /** datetime-local values. */
  start: string;
  end: string;
  status: ExperimentStatus;
  guardrails: { crashes: boolean; errors: boolean; refunds: boolean; latency: string };
}

export const blankDraft = (): Draft => ({
  key: "",
  name: "",
  hypothesis: "",
  control: "control",
  variants: [
    { name: "control", weight: "50" },
    { name: "", weight: "50" },
  ],
  goal: "",
  windowHours: "",
  start: "",
  end: "",
  status: "draft",
  guardrails: { crashes: true, errors: true, refunds: true, latency: "app.start" },
});

const local = (ms: number | null) => {
  if (ms === null) return "";
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};

export const draftOf = (e: SavedExperiment): Draft => ({
  key: e.key,
  name: e.name,
  hypothesis: e.hypothesis,
  control: e.control,
  variants: e.variants.map((v) => ({ name: v.name, weight: String(v.weight) })),
  goal: e.goal,
  windowHours: e.windowHours === null ? "" : String(e.windowHours),
  start: local(e.start),
  end: local(e.end),
  status: e.status,
  guardrails: {
    crashes: e.guardrails.some((g) => g.type === "crashes"),
    errors: e.guardrails.some((g) => g.type === "errors"),
    refunds: e.guardrails.some((g) => g.type === "refunds"),
    latency: e.guardrails.flatMap((g) => (g.type === "latency" ? [g.name] : [])).join(", "),
  },
});

/** The split a flag's rollout gives, as the server derives it: default value first, then the rollout value. */
export const flagVariants = (flag: Flag | undefined) => {
  const r = flag?.rollout;
  if (!flag || !r || r.percentage <= 0 || r.percentage >= 100 || String(r.value) === String(flag.defaultValue)) return null;
  return [
    { name: String(flag.defaultValue), weight: String(100 - r.percentage) },
    { name: String(r.value), weight: String(r.percentage) },
  ];
};

export const toInput = (d: Draft): { input: ExperimentInput } | { problem: string } => {
  const name = d.name.trim();
  if (!name) return { problem: tr("Give the experiment a name.", "Ponle un nombre al experimento.") };
  if (!/^[a-zA-Z0-9_.:-]{1,80}$/.test(d.key.trim()))
    return {
      problem: tr("Enter the flag key (letters, numbers, _ . : -).", "Indica la clave del flag (letras, números, _ . : -)."),
    };
  if (!d.goal.trim()) return { problem: tr("Enter the goal event.", "Indica el evento objetivo.") };
  const variants = d.variants.map((v) => ({ name: v.name.trim(), weight: Number(v.weight) }));
  if (variants.length < 2) return { problem: tr("Add at least two variants.", "Añade al menos dos variantes.") };
  for (const [i, v] of variants.entries()) {
    if (!v.name) return { problem: tr(`Variant ${i + 1}: enter its value.`, `Variante ${i + 1}: indica su valor.`) };
    if (!(v.weight > 0 && v.weight <= 100))
      return { problem: tr(`Variant ${i + 1}: use a weight from 0 to 100.`, `Variante ${i + 1}: usa un peso de 0 a 100.`) };
  }
  if (new Set(variants.map((v) => v.name)).size !== variants.length)
    return { problem: tr("Each variant needs a different value.", "Cada variante necesita un valor distinto.") };
  const control = d.control.trim();
  if (!variants.some((v) => v.name === control))
    return { problem: tr("Choose the control among the variants.", "Elige el control entre las variantes.") };
  const windowHours = d.windowHours.trim() === "" ? null : Number(d.windowHours);
  if (windowHours !== null && !(windowHours > 0 && windowHours <= 8760))
    return { problem: tr("Use a conversion window from 1 to 8760 hours.", "Usa una ventana de conversión de 1 a 8760 horas.") };
  const start = d.start ? new Date(d.start).getTime() : null;
  const end = d.end ? new Date(d.end).getTime() : null;
  if (start !== null && end !== null && start >= end)
    return { problem: tr("The planned end must be after the start.", "El fin previsto debe ser posterior al inicio.") };
  const latency = [
    ...new Set(
      d.guardrails.latency
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  if (latency.length > 5 || latency.some((x) => x.length > 120))
    return {
      problem: tr(
        "List at most 5 latency measurements, such as app.start.",
        "Indica como máximo 5 medidas de latencia, como app.start.",
      ),
    };
  const guardrails: Guardrail[] = [
    ...(d.guardrails.crashes ? [{ type: "crashes" as const }] : []),
    ...(d.guardrails.errors ? [{ type: "errors" as const }] : []),
    ...latency.map((name) => ({ type: "latency" as const, name })),
    ...(d.guardrails.refunds ? [{ type: "refunds" as const }] : []),
  ];
  return {
    input: {
      key: d.key.trim(),
      name,
      hypothesis: d.hypothesis.trim(),
      control,
      variants,
      goal: d.goal.trim(),
      windowHours,
      start,
      end,
      status: d.status,
      guardrails,
    },
  };
};

const inputOf = (e: SavedExperiment, status: ExperimentStatus): ExperimentInput => ({
  key: e.key,
  name: e.name,
  hypothesis: e.hypothesis,
  control: e.control,
  variants: e.variants,
  goal: e.goal,
  windowHours: e.windowHours,
  start: e.start,
  end: e.end,
  status,
  guardrails: e.guardrails,
});

const STATUS_LABEL: Record<ExperimentStatus, string> = {
  draft: tr("Draft", "Borrador"),
  running: tr("Running", "En curso"),
  stopped: tr("Stopped", "Detenido"),
};

// ───────── Editor ─────────

export const ExperimentEditor = ({ appId, experiment }: { appId: string; experiment: SavedExperiment | null }) => {
  const [draft, setDraft] = useState<Draft>(() => (experiment ? draftOf(experiment) : blankDraft()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flags = useApi<Flag[]>(`/api/apps/${encodeURIComponent(appId)}/flags`);
  const titleId = useId();
  const listId = useId();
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

  const save = async () => {
    const checked = toInput(draft);
    if ("problem" in checked) return setError(checked.problem);
    setBusy(true);
    try {
      const saved = await api<SavedExperiment>(experiment ? `${base(appId)}/${encodeURIComponent(experiment.id)}` : base(appId), {
        method: experiment ? "PUT" : "POST",
        body: checked.input,
      });
      go(experimentPath(appId, saved.id));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="card stack"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      <h2 id={titleId}>{experiment ? tr("Edit experiment", "Editar experimento") : tr("New experiment", "Nuevo experimento")}</h2>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input value={draft.name} maxLength={80} required onChange={(e) => update({ name: e.target.value })} />
      </label>
      <label className="field">
        <span>{tr("Hypothesis (optional)", "Hipótesis (opcional)")}</span>
        <input
          value={draft.hypothesis}
          maxLength={1000}
          placeholder={tr("A cheaper first month gets more trials", "Un primer mes más barato consigue más pruebas")}
          onChange={(e) => update({ hypothesis: e.target.value })}
        />
      </label>
      <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
        <label className="field">
          <span>{tr("Flag key", "Clave del flag")}</span>
          <input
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
        <label className="field">
          <span>{tr("Goal event", "Evento objetivo")}</span>
          <input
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
            type="number"
            min={1}
            max={8760}
            value={draft.windowHours}
            onChange={(e) => update({ windowHours: e.target.value })}
          />
        </label>
      </div>
      <fieldset className="stack panel">
        <legend>{tr("Variants and expected split", "Variantes y reparto esperado")}</legend>
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "Each variant is a flag value as the SDK records it. Weights are relative: 50 and 50 is an even split. The split check compares exposed users with these weights.",
            "Cada variante es un valor del flag tal como lo registra el SDK. Los pesos son relativos: 50 y 50 es un reparto igual. La comprobación del reparto compara los usuarios expuestos con estos pesos.",
          )}
        </p>
        {draft.variants.map((v, i) => (
          <div key={i} className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
            <label className="field">
              <span>{tr(`Variant ${i + 1}`, `Variante ${i + 1}`)}</span>
              <input value={v.name} maxLength={200} onChange={(e) => setVariant(i, { ...v, name: e.target.value })} />
            </label>
            <label className="field">
              <span>{tr("Weight", "Peso")}</span>
              <input
                type="number"
                min={0}
                max={100}
                step="any"
                value={v.weight}
                style={{ width: 90 }}
                onChange={(e) => setVariant(i, { ...v, weight: e.target.value })}
              />
            </label>
            <label className="row">
              <input
                type="radio"
                name="control"
                checked={draft.control === v.name && v.name !== ""}
                onChange={() => update({ control: v.name })}
              />
              <span>{tr("Control", "Control")}</span>
            </label>
            {draft.variants.length > 2 && (
              <button type="button" onClick={() => setVariant(i, null)}>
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
      </fieldset>
      <fieldset className="stack panel">
        <legend>{tr("Guardrails", "Métricas de protección")}</legend>
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "Metrics a variant must not make worse, shown next to the conversion. A variant is flagged when it is significantly worse than the control.",
            "Métricas que una variante no debe empeorar, junto a la conversión. Se marca la variante que es significativamente peor que el control.",
          )}
        </p>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {(
            [
              ["crashes", tr("Crash rate", "Tasa de cierres")],
              ["errors", tr("Non-fatal error rate", "Tasa de errores no fatales")],
              ["refunds", tr("Refund rate", "Tasa de reembolsos")],
            ] as const
          ).map(([id, label]) => (
            <label key={id} className="row">
              <input
                type="checkbox"
                checked={draft.guardrails[id]}
                onChange={(e) => update({ guardrails: { ...draft.guardrails, [id]: e.target.checked } })}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <label className="field">
          <span>{tr("Latency p75 of (comma-separated, optional)", "Latencia p75 de (separadas por comas, opcional)")}</span>
          <input
            value={draft.guardrails.latency}
            placeholder="app.start, screen.load"
            onChange={(e) => update({ guardrails: { ...draft.guardrails, latency: e.target.value } })}
          />
        </label>
      </fieldset>
      <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
        <label className="field">
          <span>{tr("Planned start (optional)", "Inicio previsto (opcional)")}</span>
          <input type="datetime-local" value={draft.start} onChange={(e) => update({ start: e.target.value })} />
        </label>
        <label className="field">
          <span>{tr("Planned end (optional)", "Fin previsto (opcional)")}</span>
          <input type="datetime-local" value={draft.end} onChange={(e) => update({ end: e.target.value })} />
        </label>
        <label className="field">
          <span>{tr("Status", "Estado")}</span>
          <select value={draft.status} onChange={(e) => update({ status: e.target.value as ExperimentStatus })}>
            {(["draft", "running", "stopped"] as const).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {tr(
          "Without a planned start, the run starts when you set the status to running. Set a planned end before you look at the results, and keep it: stopping as soon as a difference shows up overstates it.",
          "Sin inicio previsto, la ejecución empieza cuando cambias el estado a en curso. Fija el fin previsto antes de mirar los resultados y respétalo: parar en cuanto aparece una diferencia la exagera.",
        )}
      </p>
      {error && (
        <div className="error-box" role="alert">
          {error}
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
          disabled={busy}
          onClick={() => go(experiment ? experimentPath(appId, experiment.id) : `/apps/${appId}/experiments`)}
        >
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

// ───────── Results ─────────

const VERDICT_LABEL: Record<ExperimentResults["verdict"]["state"], string> = {
  collecting: tr("Collecting data", "Recogiendo datos"),
  srm: tr("Traffic split mismatch", "Reparto de tráfico descuadrado"),
  inconclusive: tr("No clear difference", "Sin diferencia clara"),
  better: tr("A variant converts better", "Una variante convierte mejor"),
  worse: tr("The variants convert worse", "Las variantes convierten peor"),
};

/** Short status next to the verdict title. */
const VERDICT_BADGE: Record<ExperimentResults["verdict"]["state"], string> = {
  collecting: tr("Not yet", "Aún no"),
  srm: tr("Check setup", "Revisar configuración"),
  inconclusive: tr("Inconclusive", "No concluyente"),
  better: tr("Winner", "Ganadora"),
  worse: tr("Worse", "Peor"),
};

/** One plain-language sentence for the verdict. */
export const verdictText = (r: ExperimentResults) => {
  const { state, winner } = r.verdict;
  const control = r.experiment.control;
  switch (state) {
    case "collecting":
      return tr(
        `Still collecting data. Pulso does not call a result until every variant has at least ${r.run.minUsersPerArm} exposed users, the run has lasted ${r.run.minDays} days and its planned end has passed.`,
        `Todavía se están recogiendo datos. Pulso no da un resultado hasta que cada variante tiene al menos ${r.run.minUsersPerArm} usuarios expuestos, la ejecución dura ${r.run.minDays} días y ha pasado su fin previsto.`,
      );
    case "srm":
      return tr(
        "Exposed users do not follow the expected split, so assignment or exposure tracking is broken somewhere. Conversion numbers cannot be trusted until you find the cause and start a new run.",
        "Los usuarios expuestos no siguen el reparto esperado, así que la asignación o el registro de exposiciones falla en algún punto. Las conversiones no son fiables hasta que encuentres la causa y empieces una nueva ejecución.",
      );
    case "inconclusive":
      return tr(
        `No variant differs clearly from ${control}: every 95% interval of the difference includes zero. Any real difference is smaller than this run can detect.`,
        `Ninguna variante se distingue claramente de ${control}: todos los intervalos del 95 % de la diferencia incluyen el cero. Si hay una diferencia real, es menor de lo que esta ejecución puede detectar.`,
      );
    case "better":
      return tr(
        `${winner ?? ""} converts better than ${control}: the 95% interval of the difference is entirely above zero.`,
        `${winner ?? ""} convierte mejor que ${control}: el intervalo del 95 % de la diferencia está entero por encima de cero.`,
      );
    case "worse":
      return tr(
        `No variant beats ${control}, and at least one converts worse: its 95% interval is entirely below zero.`,
        `Ninguna variante supera a ${control} y al menos una convierte peor: su intervalo del 95 % está entero por debajo de cero.`,
      );
  }
};

const reasonText = (reason: VerdictReason, r: ExperimentResults) => {
  switch (reason) {
    case "not_started":
      return tr(
        "The experiment has not started: set it to running or give it a planned start.",
        "El experimento no ha empezado: ponlo en curso o indica un inicio previsto.",
      );
    case "few_users": {
      const few = r.srm.variants.filter((v) => v.users < r.run.minUsersPerArm).map((v) => `${v.variant} (${int(v.users)})`);
      return tr(
        `Fewer than ${r.run.minUsersPerArm} exposed users in: ${few.join(", ")}.`,
        `Menos de ${r.run.minUsersPerArm} usuarios expuestos en: ${few.join(", ")}.`,
      );
    }
    case "too_short":
      return tr(
        `The run has lasted ${decimal(r.run.elapsedDays, 1)} of at least ${r.run.minDays} days, so it may miss weekly patterns.`,
        `La ejecución dura ${decimal(r.run.elapsedDays, 1)} de al menos ${r.run.minDays} días, así que puede no recoger los patrones semanales.`,
      );
    case "before_planned_end":
      return tr(
        `The planned end (${date(r.experiment.end)}) has not passed yet.`,
        `Aún no ha pasado el fin previsto (${date(r.experiment.end)}).`,
      );
    case "srm":
      return tr(
        `Split check failed: p = ${r.srm.pValue?.toExponential(2) ?? "—"}, below ${r.srm.threshold}.`,
        `Falla la comprobación del reparto: p = ${r.srm.pValue?.toExponential(2) ?? "—"}, menor que ${r.srm.threshold}.`,
      );
    case "srm_unchecked":
      return tr(
        "Too few exposed users to check the traffic split yet.",
        "Aún hay muy pocos usuarios expuestos para comprobar el reparto.",
      );
    case "unexpected_variants":
      return tr(
        `Some exposures have values that are not variants of this experiment: ${r.srm.unexpected.map((u) => `${u.variant} (${int(u.users)})`).join(", ")}. They are left out of the split check.`,
        `Algunas exposiciones tienen valores que no son variantes de este experimento: ${r.srm.unexpected.map((u) => `${u.variant} (${int(u.users)})`).join(", ")}. Quedan fuera de la comprobación del reparto.`,
      );
    case "guardrail":
      return tr(
        `Significantly worse on a guardrail: ${guardrailAlerts(r)}. Check it before shipping the variant, whatever the conversion says.`,
        `Significativamente peor en una métrica de protección: ${guardrailAlerts(r)}. Revísalo antes de publicar la variante, diga lo que diga la conversión.`,
      );
    case "stopped_early":
      return tr(
        "It was stopped before its planned end. Early stops overstate differences more often, so read the result with care.",
        "Se detuvo antes del fin previsto. Las paradas tempranas exageran las diferencias con más frecuencia, así que interpreta el resultado con cautela.",
      );
  }
};

const SplitCheck = ({ r }: { r: ExperimentResults }) => (
  <section className="card stack" data-testid="split-check">
    <div className="card-head">
      <h2>{tr("Expected vs. observed split", "Reparto esperado frente a observado")}</h2>
      <span className="sub">
        {r.srm.checked
          ? `χ² = ${decimal(r.srm.chiSquare ?? 0, 2)} · p = ${r.srm.pValue !== null && r.srm.pValue < 0.0001 ? r.srm.pValue.toExponential(2) : decimal(r.srm.pValue ?? 1, 4)}`
          : tr("not checked yet", "aún sin comprobar")}
      </span>
    </div>
    {r.srm.mismatch && (
      <div className="notice" role="alert">
        <strong>{tr("Sample ratio mismatch. ", "Descuadre del reparto. ")}</strong>
        {tr(
          `A split this far from the expected weights happens by chance less than ${r.srm.threshold * 100}% of the time. Check the flag rules and rollout, where the exposure is recorded, and whether a variant crashes or loads slower before the exposure is sent.`,
          `Un reparto tan alejado de los pesos esperados ocurre por azar menos del ${r.srm.threshold * 100} % de las veces. Revisa las reglas y el reparto del flag, dónde se registra la exposición y si una variante falla o tarda más en cargar antes de enviarla.`,
        )}
      </div>
    )}
    <DataTable
      rows={r.srm.variants}
      columns={[
        { key: "variant", label: tr("Variant", "Variante"), render: (v) => v.variant },
        { key: "expected", label: tr("Expected share", "Proporción esperada"), num: true, render: (v) => pct(v.expectedShare) },
        { key: "observed", label: tr("Observed share", "Proporción observada"), num: true, render: (v) => pct(v.observedShare) },
        {
          key: "expectedUsers",
          label: tr("Expected users", "Usuarios esperados"),
          num: true,
          render: (v) => int(Math.round(v.expectedUsers)),
        },
        { key: "users", label: tr("Exposed users", "Usuarios expuestos"), num: true, render: (v) => int(v.users) },
      ]}
    />
  </section>
);

const guardrailLabel = (g: Pick<GuardrailResult, "type" | "name">) =>
  g.type === "crashes"
    ? tr("Crash rate", "Tasa de cierres")
    : g.type === "errors"
      ? tr("Non-fatal error rate", "Tasa de errores no fatales")
      : g.type === "refunds"
        ? tr("Refund rate", "Tasa de reembolsos")
        : tr(`Latency p75 of ${g.name ?? ""}`, `Latencia p75 de ${g.name ?? ""}`);

/** "v2 (Crash rate), v3 (Refund rate)" for the guardrail reason. */
const guardrailAlerts = (r: ExperimentResults) =>
  r.guardrails.flatMap((g) => g.worse.map((v) => `${v} (${guardrailLabel(g)})`)).join(", ");

const rateText = (v: { count: number; n: number; rate: number | null; low: number | null; high: number | null }) =>
  v.rate === null ? "—" : `${pct(v.rate)} [${pct(v.low ?? 0)}, ${pct(v.high ?? 0)}] · ${int(v.count)} / ${int(v.n)}`;

const GuardrailTable = ({ g, range }: { g: GuardrailResult; range?: DayRange }) => {
  const latency = g.type === "latency";
  const unit =
    g.unit === "payers"
      ? tr("refunded payers / payers", "pagadores reembolsados / pagadores")
      : latency
        ? tr("slow users / measured users", "usuarios lentos / usuarios medidos")
        : tr("users / exposed users", "usuarios / usuarios expuestos");
  const columns: Column<(typeof g.variants)[number]>[] = [
    {
      key: "variant",
      label: tr("Variant", "Variante"),
      render: (v) => `${v.variant}${v.isControl ? ` (${tr("control", "control")})` : ""}`,
      value: (v) => v.variant,
      extra: [{ label: tr("Control", "Control"), value: (v) => v.isControl }],
    },
    ...(latency
      ? [
          {
            key: "p75",
            label: "p75",
            num: true,
            render: (v: (typeof g.variants)[number]) => (v.p75 == null ? "—" : `${decimal(v.p75, 0)} ms`),
            csvLabel: "p75 (ms)",
            value: (v: (typeof g.variants)[number]) => v.p75,
          },
          {
            key: "p75d",
            label: tr("p75 vs. control", "p75 frente al control"),
            num: true,
            render: (v: (typeof g.variants)[number]) =>
              v.p75Difference == null ? "—" : `${v.p75Difference > 0 ? "+" : ""}${decimal(v.p75Difference, 0)} ms`,
            csvLabel: `${tr("p75 vs. control", "p75 frente al control")} (ms)`,
            value: (v: (typeof g.variants)[number]) => v.p75Difference,
          },
        ]
      : []),
    {
      key: "rate",
      label: `${tr("Rate", "Tasa")} (${unit})`,
      num: true,
      render: (v) => rateText(v),
      csvLabel: ratioHeader(`${tr("Rate", "Tasa")} (${unit})`),
      value: (v) => v.rate,
      extra: [
        { label: tr("Count", "Veces"), value: (v) => v.count },
        { label: tr("Out of", "De un total de"), value: (v) => v.n },
        { label: ratioHeader(tr("CI 95% low", "IC 95 % inferior")), value: (v) => v.low },
        { label: ratioHeader(tr("CI 95% high", "IC 95 % superior")), value: (v) => v.high },
      ],
    },
    {
      key: "difference",
      label: tr("Difference vs. control (pp, 95% CI)", "Diferencia frente al control (pp, IC 95 %)"),
      num: true,
      render: (v) => (v.vsControl ? `${pp(v.vsControl.difference)} [${pp(v.vsControl.low)}, ${pp(v.vsControl.high)}]` : "—"),
      csvLabel: ratioHeader(tr("Difference vs. control", "Diferencia frente al control")),
      value: (v) => v.vsControl?.difference,
      extra: [
        { label: ratioHeader(tr("Difference CI 95% low", "Diferencia IC 95 % inferior")), value: (v) => v.vsControl?.low },
        { label: ratioHeader(tr("Difference CI 95% high", "Diferencia IC 95 % superior")), value: (v) => v.vsControl?.high },
      ],
    },
    ...(g.type === "crashes"
      ? [
          {
            key: "sessions",
            label: tr("Crashed sessions", "Sesiones con cierre"),
            num: true,
            render: (v: (typeof g.variants)[number]) =>
              v.sessionRate == null ? "—" : `${pct(v.sessionRate)} · ${int(v.crashedSessions)} / ${int(v.sessions)}`,
            csvLabel: ratioHeader(tr("Crashed sessions", "Sesiones con cierre")),
            value: (v: (typeof g.variants)[number]) => v.sessionRate,
            extra: [
              {
                label: tr("Crashed sessions", "Sesiones con cierre"),
                value: (v: (typeof g.variants)[number]) => v.crashedSessions,
              },
              { label: tr("Sessions", "Sesiones"), value: (v: (typeof g.variants)[number]) => v.sessions },
            ],
          },
        ]
      : []),
    {
      key: "flag",
      label: tr("Guardrail", "Protección"),
      render: (v) =>
        v.isControl
          ? "—"
          : v.worse
            ? tr("worse", "peor")
            : v.vsControl?.lowSample
              ? tr("low sample", "muestra baja")
              : tr("ok", "bien"),
      value: (v) =>
        v.isControl
          ? null
          : v.worse
            ? tr("worse", "peor")
            : v.vsControl?.lowSample
              ? tr("low sample", "muestra baja")
              : tr("ok", "bien"),
    },
  ];
  return (
    <div className="stack" data-testid={`guardrail-${g.type}${g.name ? `-${g.name}` : ""}`}>
      <h3 style={{ margin: 0 }}>
        {guardrailLabel(g)}{" "}
        {g.worse.length > 0 && (
          <span className="badge warn">
            {tr("worse: ", "peor: ")}
            {g.worse.join(", ")}
          </span>
        )}
      </h3>
      <div className="row">
        <span className="spacer" />
        <CsvButton
          report={`guardrail-${g.type}${g.name ? `-${g.name}` : ""}`}
          title={guardrailLabel(g)}
          columns={columns}
          rows={g.variants}
          range={range}
        />
      </div>
      <DataTable rows={g.variants} columns={columns} />
    </div>
  );
};

const Guardrails = ({ r, range }: { r: ExperimentResults; range?: DayRange }) =>
  r.guardrails.length === 0 ? null : (
    <section className="card stack" data-testid="guardrails">
      <h2>{tr("Guardrails", "Métricas de protección")}</h2>
      {r.guardrails.map((g) => (
        <GuardrailTable key={`${g.type}:${g.name ?? ""}`} g={g} range={range} />
      ))}
      <p className="muted small" style={{ margin: 0 }}>
        {tr(
          "Counted from each user's first exposure until the run end or their conversion window. Guardrails are flagged as soon as they are significantly worse, before the verdict is mature, so a flag early in the run is a reason to look, not proof.",
          "Se cuentan desde la primera exposición de cada usuario hasta el fin de la ejecución o su ventana de conversión. Las métricas de protección se marcan en cuanto son significativamente peores, antes de que el veredicto sea firme, así que una marca al principio es un motivo para revisar, no una prueba.",
        )}
      </p>
      <Definitions inline metrics={["experimentGuardrails"]} />
    </section>
  );

const ResultsView = ({ r }: { r: ExperimentResults }) => {
  const decided = r.verdict.state !== "collecting" && r.verdict.state !== "srm";
  const range: DayRange | undefined =
    r.run.start === null
      ? undefined
      : { from: isoDay(r.run.start), to: isoDay(Math.min(r.run.end ?? r.run.computedAt, r.run.computedAt)) };
  const armColumns: Column<ExperimentArm>[] = [
    {
      key: "variant",
      label: tr("Variant", "Variante"),
      render: (a) => `${a.variant}${a.isControl ? ` (${tr("control", "control")})` : ""}`,
      value: (a) => a.variant,
      extra: [{ label: tr("Control", "Control"), value: (a) => a.isControl ?? false }],
    },
    {
      key: "converted",
      label: tr("Converted / exposed", "Convertidos / expuestos"),
      num: true,
      render: (a) => `${int(a.converted)} / ${int(a.users)}`,
      csvLabel: tr("Converted", "Convertidos"),
      value: (a) => a.converted,
      extra: [{ label: tr("Exposed", "Expuestos"), value: (a) => a.users }],
    },
    {
      key: "rate",
      label: tr("Conversion (95% CI)", "Conversión (IC 95 %)"),
      num: true,
      render: (a) => `${pct(a.rate)} [${pct(a.low)}, ${pct(a.high)}]`,
      csvLabel: ratioHeader(tr("Conversion", "Conversión")),
      value: (a) => a.rate,
      extra: [
        { label: ratioHeader(tr("Conversion CI 95% low", "Conversión IC 95 % inferior")), value: (a) => a.low },
        { label: ratioHeader(tr("Conversion CI 95% high", "Conversión IC 95 % superior")), value: (a) => a.high },
      ],
    },
    {
      key: "difference",
      label: tr("Difference vs. control (pp, 95% CI)", "Diferencia frente al control (pp, IC 95 %)"),
      num: true,
      render: (a) => (a.vsControl ? `${pp(a.vsControl.difference)} [${pp(a.vsControl.low)}, ${pp(a.vsControl.high)}]` : "—"),
      csvLabel: ratioHeader(tr("Difference vs. control", "Diferencia frente al control")),
      value: (a) => a.vsControl?.difference,
      extra: [
        { label: ratioHeader(tr("Difference CI 95% low", "Diferencia IC 95 % inferior")), value: (a) => a.vsControl?.low },
        { label: ratioHeader(tr("Difference CI 95% high", "Diferencia IC 95 % superior")), value: (a) => a.vsControl?.high },
      ],
    },
    {
      key: "arpu",
      label: tr("Revenue per user", "Ingresos por usuario"),
      num: true,
      render: (a) => money(a.arpu),
      csvLabel: usdHeader(tr("Revenue per user", "Ingresos por usuario")),
      value: (a) => a.arpu,
    },
    ...(decided
      ? [
          {
            key: "verdict",
            label: tr("Verdict", "Veredicto"),
            render: (a: ExperimentArm) => {
              const v = r.verdict.variants[a.variant];
              return v === "better"
                ? tr("better", "mejor")
                : v === "worse"
                  ? tr("worse", "peor")
                  : v
                    ? tr("unclear", "no clara")
                    : "—";
            },
            value: (a: ExperimentArm) => {
              const v = r.verdict.variants[a.variant];
              return v === "better"
                ? tr("better", "mejor")
                : v === "worse"
                  ? tr("worse", "peor")
                  : v
                    ? tr("unclear", "no clara")
                    : null;
            },
          },
        ]
      : []),
  ];
  return (
    <>
      <section className="card stack" data-testid="verdict" aria-live="polite">
        <div className="card-head">
          <h2>{VERDICT_LABEL[r.verdict.state]}</h2>
          <span className={`badge ${r.verdict.state === "better" ? "good" : r.verdict.state === "inconclusive" ? "" : "warn"}`}>
            {VERDICT_BADGE[r.verdict.state]}
          </span>
        </div>
        <p style={{ margin: 0 }}>{verdictText(r)}</p>
        {r.verdict.reasons.filter((x) => x !== "srm").length > 0 && (
          <ul style={{ margin: 0 }}>
            {r.verdict.reasons
              .filter((x) => x !== "srm")
              .map((reason) => (
                <li key={reason}>{reasonText(reason, r)}</li>
              ))}
          </ul>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          {r.run.start === null
            ? tr("Not started.", "Sin empezar.")
            : tr(
                `Run from ${date(r.run.start)}${r.run.end !== null ? ` to ${date(r.run.end)}` : ""} · ${decimal(r.run.elapsedDays, 1)} days.`,
                `Ejecución desde ${date(r.run.start)}${r.run.end !== null ? ` hasta ${date(r.run.end)}` : ""} · ${decimal(r.run.elapsedDays, 1)} días.`,
              )}
        </p>
      </section>
      <SplitCheck r={r} />
      <section className="card stack" data-testid="variants">
        <div className="card-head">
          <h2>{tr("Conversion by variant", "Conversión por variante")}</h2>
          <span className="spacer" />
          <CsvButton
            report={`experiment-${r.experiment.key}`}
            title={tr("Conversion by variant", "Conversión por variante")}
            columns={armColumns}
            rows={r.arms}
            range={range}
          />
        </div>
        <DataTable rows={r.arms} columns={armColumns} />
        {r.arms.some((a) => (a.crossovers ?? 0) > 0) && (
          <p className="muted small" style={{ margin: 0 }}>
            {int(r.arms.reduce((sum, a) => sum + (a.crossovers ?? 0), 0))}{" "}
            {tr(
              "users later saw another variant. They stay in their first variant.",
              "usuarios vieron después otra variante. Se quedan en la primera.",
            )}
          </p>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "pp = percentage points. Intervals assume random assignment and a fixed horizon, with no correction for several variants.",
            "pp = puntos porcentuales. Los intervalos suponen asignación aleatoria y horizonte fijo, sin corrección por varias variantes.",
          )}
        </p>
        <Definitions inline metrics={["experimentConversion", "experimentDifference", "experimentSrm", "experimentVerdict"]} />
      </section>
      <Guardrails r={r} range={range} />
    </>
  );
};

const ExperimentDetail = ({ appId, experiment, days }: { appId: string; experiment: SavedExperiment; days: number }) => {
  const canWrite = useAccess().can("write");
  const path = `${base(appId)}/${encodeURIComponent(experiment.id)}`;
  const results = useApi<ExperimentResults>(`${path}/results?days=${days}`);
  const [current, setCurrent] = useState(experiment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteTitle = useId();

  const setStatus = async (status: ExperimentStatus) => {
    setBusy(true);
    setError(null);
    try {
      setCurrent(await api<SavedExperiment>(path, { method: "PUT", body: inputOf(current, status) }));
      results.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api(path, { method: "DELETE" });
      go(`/apps/${appId}/experiments`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <section className="card stack">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>
            {current.name} <span className="badge">{STATUS_LABEL[current.status]}</span>
          </h2>
          <a href={`#/apps/${appId}/experiments`}>{tr("All experiments", "Todos los experimentos")}</a>
        </div>
        {current.hypothesis && <p style={{ margin: 0 }}>{current.hypothesis}</p>}
        <p className="muted small" style={{ margin: 0 }}>
          {tr("Flag", "Flag")} <code>{current.key}</code> · {tr("goal", "objetivo")} <code>{current.goal}</code>
          {current.windowHours !== null && ` · ${tr("window", "ventana")} ${current.windowHours} h`} ·{" "}
          {current.variants.map((v) => `${v.name}${v.name === current.control ? "*" : ""} ${v.weight}`).join(" / ")}
          {current.start !== null && ` · ${tr("planned start", "inicio previsto")} ${date(current.start)}`}
          {current.end !== null && ` · ${tr("planned end", "fin previsto")} ${date(current.end)}`}
        </p>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        {canWrite && (
          <div className="row">
            {current.status !== "running" && (
              <button type="button" className="primary" disabled={busy} onClick={() => void setStatus("running")}>
                {current.status === "draft" ? tr("Start", "Empezar") : tr("Resume", "Reanudar")}
              </button>
            )}
            {current.status === "running" && (
              <button type="button" disabled={busy} onClick={() => void setStatus("stopped")}>
                {tr("Stop", "Detener")}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => go(`${experimentPath(appId, current.id)}/edit`)}>
              {tr("Edit", "Editar")}
            </button>
            <button type="button" className="danger" disabled={busy} onClick={() => setDeleting(true)}>
              {tr("Delete", "Borrar")}
            </button>
          </div>
        )}
      </section>
      {results.error && <div className="error-box">{results.error}</div>}
      {results.data && <ResultsView r={results.data} />}
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${current.name}"?`, `¿Borrar «${current.name}»?`)}</h2>
          <p style={{ margin: 0 }}>
            {tr(
              "Only the experiment definition is deleted. The flag and the exposure events stay as they are.",
              "Solo se borra la definición del experimento. El flag y los eventos de exposición no cambian.",
            )}
          </p>
          <div className="row">
            <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete experiment", "Borrar experimento")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setDeleting(false)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

/** #/apps/:appId/experiments/:id[/edit], or /new to create one. */
const ExperimentPage = ({ appId, id, editing, days }: { appId: string; id: string; editing: boolean; days: number }) => {
  const canWrite = useAccess().can("write");
  const isNew = id === "new";
  const { data, error } = useApi<SavedExperiment>(isNew ? null : `${base(appId)}/${encodeURIComponent(id)}`);
  if (isNew || editing) {
    if (!canWrite)
      return (
        <div className="notice">
          {tr(
            "Only people who can edit can create or change experiments.",
            "Solo quien puede editar puede crear o cambiar experimentos.",
          )}
        </div>
      );
    if (isNew) return <ExperimentEditor appId={appId} experiment={null} />;
  }
  if (error) return <div className="error-box">{error}</div>;
  if (!data || data.id !== id) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  return editing ? (
    <ExperimentEditor key={data.id} appId={appId} experiment={data} />
  ) : (
    <ExperimentDetail key={data.id} appId={appId} experiment={data} days={days} />
  );
};

const ExperimentList = ({ appId }: { appId: string }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<{ experiments: SavedExperiment[] }>(base(appId));
  const titleId = useId();
  const list = data?.experiments;
  return (
    <section className="card stack" aria-labelledby={titleId}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 id={titleId}>{tr("Experiments", "Experimentos")}</h2>
        {canWrite && (
          <button type="button" className="primary" onClick={() => go(`/apps/${appId}/experiments/new`)}>
            {tr("New experiment", "Nuevo experimento")}
          </button>
        )}
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {tr(
          "A saved experiment keeps its flag, variants, expected split, goal and run dates, checks the traffic split and only calls a result when the data is mature.",
          "Un experimento guardado conserva su flag, variantes, reparto esperado, objetivo y fechas, comprueba el reparto del tráfico y solo da un resultado cuando los datos son suficientes.",
        )}
      </p>
      {error && (
        <div className="error-box" role="alert">
          {error} <button onClick={reload}>{tr("Retry", "Reintentar")}</button>
        </div>
      )}
      {list && list.length === 0 && (
        <div className="empty">{tr("No saved experiments yet.", "Todavía no hay experimentos guardados.")}</div>
      )}
      {list && list.length > 0 && (
        <ul className="stack" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
          {list.map((e) => (
            <li key={e.id}>
              <a href={`#${experimentPath(appId, e.id)}`}>
                <strong>{e.name}</strong>
              </a>{" "}
              <span className="badge">{STATUS_LABEL[e.status]}</span>
              <div className="muted small">
                <code>{e.key}</code> → <code>{e.goal}</code> · {e.variants.map((v) => v.name).join(" / ")}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

// ───────── Ad-hoc comparison ─────────

const comparisonColumns: Column<ExperimentArm>[] = [
  {
    key: "variant",
    label: tr("Variant", "Variante"),
    render: (a) => a.variant,
    value: (a) => a.variant,
    extra: [{ label: tr("Control", "Control"), value: (a) => a.isControl ?? false }],
  },
  { key: "converted", label: tr("Converted", "Convertidos"), render: (a) => a.converted, value: (a) => a.converted },
  { key: "users", label: tr("Users", "Usuarios"), render: (a) => a.users, value: (a) => a.users },
  {
    key: "rate",
    label: ratioHeader(tr("Conversion", "Conversión")),
    render: (a) => pct(a.rate),
    value: (a) => a.rate,
    extra: [
      { label: ratioHeader(tr("Conversion CI 95% low", "Conversión IC 95 % inferior")), value: (a) => a.low },
      { label: ratioHeader(tr("Conversion CI 95% high", "Conversión IC 95 % superior")), value: (a) => a.high },
    ],
  },
  {
    key: "revenue",
    label: usdHeader(tr("Net revenue", "Ingresos netos")),
    render: (a) => money(a.revenue),
    value: (a) => a.revenue,
  },
  {
    key: "arpu",
    label: usdHeader(tr("Revenue per user", "Ingresos por usuario")),
    render: (a) => money(a.arpu),
    value: (a) => a.arpu,
  },
];

const AdHoc = ({ app, days }: Pick<TabProps, "app" | "days">) => {
  const [query, setQuery] = useState("");
  const { data, error, loading } = useApi<ExperimentResult[]>(
    query ? `/api/apps/${app.id}/experiments?days=${days}&${query}` : null,
  );
  const comparisons = (data ?? []).filter((r) => r.vsControl);
  const crossovers = (data ?? []).reduce((sum, r) => sum + (r.crossovers ?? 0), 0);
  return (
    <section className="stack card">
      <h2>{tr("Quick comparison", "Comparación rápida")}</h2>
      <p>
        {tr(
          "Compare any flag without saving an experiment. Conversions and production revenue count from each user’s first exposure in the run. Without a run start, the first exposure ever must fall within the selected period. When you reuse a flag key, set the run start so earlier participants join the new run.",
          "Compara cualquier flag sin guardar un experimento. Se atribuyen las conversiones y los ingresos de producción desde la primera exposición de cada usuario en la ejecución. Sin inicio de ejecución, la primera exposición debe caer en el período elegido. Si reutilizas una clave, indica el inicio para que los participantes anteriores entren en la nueva ejecución.",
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
      {data && !error && (
        <div className="row">
          <span className="spacer" />
          <CsvButton
            report={`comparison-${new URLSearchParams(query).get("key") ?? ""}`}
            title={tr("Quick comparison", "Comparación rápida")}
            columns={comparisonColumns}
            rows={data}
            disabled={loading}
          />
        </div>
      )}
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
            "A quick comparison has no expected split and no verdict. Save an experiment to get the split check and a verdict that waits for mature data. Intervals assume random assignment, a fixed horizon and no correction for repeated looks or several variants.",
            "Una comparación rápida no tiene reparto esperado ni veredicto. Guarda un experimento para comprobar el reparto y obtener un veredicto que espera a tener datos suficientes. Los intervalos suponen asignación aleatoria, horizonte fijo y ninguna corrección por revisiones repetidas o varias variantes.",
          )}
        </p>
      )}
      <Definitions inline metrics={["experimentConversion", "experimentDifference"]} />
    </section>
  );
};

export function ExperimentsTab({ app, days, sub }: TabProps) {
  if (sub[0]) return <ExperimentPage key={sub.join("/")} appId={app.id} id={sub[0]} editing={sub[1] === "edit"} days={days} />;
  return (
    <div className="stack">
      <ExperimentList appId={app.id} />
      <AdHoc app={app} days={days} />
    </div>
  );
}
