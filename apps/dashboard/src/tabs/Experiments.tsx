import "../styles/explore.css";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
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
  type GuardrailVariant,
  type SavedExperiment,
  type VerdictReason,
} from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { type Column, DataTable, TableViewport } from "../charts.tsx";
import { CsvButton, ratioHeader, usdHeader } from "../CsvButton.tsx";
import { type DayRange, isoDay } from "../csv.ts";
import { Definitions } from "../definitions.tsx";
import { Dialog } from "../Dialog.tsx";
import { date, int, money, pct, shortDay } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { LevelIcon } from "../level.tsx";
import { decimal, tr } from "../locale.ts";
import { Loading, PageAction, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";

// The Experiments tab: saved experiments (list, editor and results with the SRM check and verdict) at
// #/apps/:appId/experiments[/new | /:id | /:id/edit], and the ad-hoc comparison of any flag below the list.

export type ExperimentResult = ExperimentArm;
const pp = (x: number) => (x > 0 ? "+" : "") + decimal(x * 100, 2);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const base = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/experiments/saved`;
const experimentPath = (appId: string, id: string) => `/apps/${appId}/experiments/${encodeURIComponent(id)}`;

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

/** The experiment a draft describes, or what to fix first and in which field. */
const checkDraft = (d: Draft): { input: ExperimentInput } | { problem: string; field: string } => {
  const name = d.name.trim();
  if (!name) return { field: "name", problem: tr("Give the experiment a name.", "Ponle un nombre al experimento.") };
  if (!/^[a-zA-Z0-9_.:-]{1,80}$/.test(d.key.trim()))
    return {
      field: "key",
      problem: tr("Enter the flag key (letters, numbers, _ . : -).", "Indica la clave del flag (letras, números, _ . : -)."),
    };
  if (!d.goal.trim()) return { field: "goal", problem: tr("Enter the goal event.", "Indica el evento objetivo.") };
  const variants = d.variants.map((v) => ({ name: v.name.trim(), weight: Number(v.weight) }));
  if (variants.length < 2)
    return { field: "variant-0", problem: tr("Add at least two variants.", "Añade al menos dos variantes.") };
  for (const [i, v] of variants.entries()) {
    if (!v.name)
      return { field: `variant-${i}`, problem: tr(`Variant ${i + 1}: enter its value.`, `Variante ${i + 1}: indica su valor.`) };
    if (!(v.weight > 0 && v.weight <= 100))
      return {
        field: `weight-${i}`,
        problem: tr(`Variant ${i + 1}: use a weight from 0 to 100.`, `Variante ${i + 1}: usa un peso de 0 a 100.`),
      };
  }
  if (new Set(variants.map((v) => v.name)).size !== variants.length)
    return {
      field: "variant-1",
      problem: tr("Each variant needs a different value.", "Cada variante necesita un valor distinto."),
    };
  const control = d.control.trim();
  if (!variants.some((v) => v.name === control))
    return { field: "control", problem: tr("Choose the control among the variants.", "Elige el control entre las variantes.") };
  const windowHours = d.windowHours.trim() === "" ? null : Number(d.windowHours);
  if (windowHours !== null && !(windowHours > 0 && windowHours <= 8760))
    return {
      field: "windowHours",
      problem: tr("Use a conversion window from 1 to 8760 hours.", "Usa una ventana de conversión de 1 a 8760 horas."),
    };
  const start = d.start ? new Date(d.start).getTime() : null;
  const end = d.end ? new Date(d.end).getTime() : null;
  if (start !== null && end !== null && start >= end)
    return {
      field: "end",
      problem: tr("The planned end must be after the start.", "El fin previsto debe ser posterior al inicio."),
    };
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
      field: "latency",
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

export const toInput = (d: Draft): { input: ExperimentInput } | { problem: string } => {
  const checked = checkDraft(d);
  return "problem" in checked ? { problem: checked.problem } : checked;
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

/** The state in words, with the date that matters while it runs. */
const stateText = (e: SavedExperiment) =>
  e.status !== "running" || e.end === null
    ? STATUS_LABEL[e.status]
    : e.end < Date.now()
      ? tr("Running, past its planned end", "En curso, pasado su fin previsto")
      : tr(`Running until ${shortDay(isoDay(e.end))}`, `En curso hasta el ${shortDay(isoDay(e.end))}`);

// ───────── Editor ─────────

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

// ───────── Intervals ─────────

type Bounds = { low: number; high: number };
type Tone = "good" | "bad" | null;

/** One scale for every interval that is read together, with zero always on it and room for the figures at the ends. */
export const intervalScale = (all: readonly Bounds[]): [number, number] => {
  const low = Math.min(0, ...all.map((b) => b.low));
  const high = Math.max(0, ...all.map((b) => b.high));
  const room = (high - low || 1) * 0.16;
  return [low - room, high + room];
};

/** Green or red only when the whole interval is on one side of zero. One that includes zero proves nothing. */
export const intervalTone = ({ low, high }: Bounds, better: "up" | "down"): Tone =>
  low > 0 ? (better === "up" ? "good" : "bad") : high < 0 ? (better === "down" ? "good" : "bad") : null;

const signed = (n: number, text: string) => (n > 0 ? `+${text}` : n < 0 ? `−${text}` : text);
/** "+10.5": percentage points of a ratio. */
const points = (x: number) => signed(Number((x * 100).toFixed(1)), decimal(Math.abs(x * 100), 1));
const dollars = (x: number) => signed(Number(x.toFixed(2)), money(Math.abs(x)));

/** A 95% interval as a line with its two ends written, the best estimate as a dot, and a mark at zero. */
const Interval = ({
  low,
  high,
  point,
  scale: [from, to],
  tone,
  format,
  zero = false,
}: Bounds & { point: number; scale: [number, number]; tone: Tone; format: (n: number) => string; zero?: boolean }) => {
  const at = (v: number) => ((v - from) / (to - from)) * 100;
  const left = (v: number) => ({ left: `${at(v)}%` });
  const tight = at(high) - at(low) < 22;
  const crowded = [low, high].some((v) => Math.abs(at(v) - at(0)) < 12) || (tight && Math.abs(at(point) - at(0)) < 24);
  return (
    <div
      className={`interval${tone ? ` ${tone}` : ""}${tight ? " tight" : ""}`}
      role="img"
      aria-label={tr(
        `${format(point)}, 95% interval from ${format(low)} to ${format(high)}`,
        `${format(point)}, intervalo del 95 % de ${format(low)} a ${format(high)}`,
      )}
    >
      <i className="interval-zero" style={left(0)} />
      <i className="interval-line" style={{ ...left(low), width: `${at(high) - at(low)}%` }} />
      <i className="interval-point" style={left(point)} />
      <em style={left(low)}>{format(low)}</em>
      {zero && !crowded && <em style={left(0)}>0</em>}
      <em style={left(high)}>{format(high)}</em>
    </div>
  );
};

const sideText = ({ low, high }: Bounds) =>
  low > 0
    ? tr("The whole interval is above zero.", "Todo el intervalo está por encima de cero.")
    : high < 0
      ? tr("The whole interval is below zero.", "Todo el intervalo está por debajo de cero.")
      : tr("The interval includes zero.", "El intervalo incluye el cero.");

type Compared = ExperimentArm & { vsControl: ExperimentComparison };
const comparedArms = (arms: readonly ExperimentArm[]) => arms.filter((a): a is Compared => !!a.vsControl);

/** How each variant moved one metric, on one scale. A single variant gets the large figure. */
const Effect = ({
  title,
  arms,
  bounds,
  format,
  detail,
  decided,
}: {
  title: ReactNode;
  arms: Compared[];
  bounds: (c: ExperimentComparison) => Bounds & { point: number };
  format: (n: number, long?: boolean) => string;
  detail: (a: Compared) => string;
  /** Before there is a verdict nothing is colored: an early interval that misses zero is not a result. */
  decided: boolean;
}) => {
  const scale = intervalScale(arms.map((a) => bounds(a.vsControl)));
  return (
    <div>
      <h3>{title}</h3>
      {arms.map((a) => {
        const b = bounds(a.vsControl);
        const text = format(b.point, true);
        return (
          <div key={a.variant} className="experiment-effect">
            {arms.length === 1 ? (
              <p className="figure">{text}</p>
            ) : (
              <p>
                <strong>{a.variant}</strong> {text}
              </p>
            )}
            <Interval {...b} scale={scale} tone={decided ? intervalTone(b, "up") : null} format={(n) => format(n)} zero />
            <p className="sub">
              {detail(a)} {sideText(b)}
            </p>
          </div>
        );
      })}
    </div>
  );
};

/** One variant against the control outside a saved experiment. It is never colored: nothing checked its split. */
function VersusControl({ variant, c, scale }: { variant: string; c: ExperimentComparison; scale: [number, number] }) {
  const winner = c.low > 0 ? variant : c.high < 0 ? c.control : null;
  return (
    <div className="experiment-versus" data-testid={`versus-${variant}`}>
      <h3>
        {variant} {tr("vs.", "frente a")} {c.control}: {pp(c.difference)} {tr("percentage points", "puntos porcentuales")}
        {c.relativeLift !== null && ` (${c.relativeLift > 0 ? "+" : ""}${pct(c.relativeLift)} ${tr("relative", "relativo")})`}
      </h3>
      <Interval low={c.low} high={c.high} point={c.difference} scale={scale} tone={null} format={points} zero />
      <p>
        {winner
          ? tr("The difference favors ", "La diferencia favorece a ") + winner + "."
          : tr(
              "The interval includes zero. There is no clear difference yet.",
              "El intervalo incluye cero. Aún no se distingue una diferencia.",
            )}{" "}
        {c.lowSample &&
          tr(
            "Low sample: an arm has fewer than 100 users, so the interval is still wide.",
            "Muestra baja: un grupo tiene menos de 100 usuarios y el intervalo aún es amplio.",
          )}
      </p>
      <p className="sub">
        {tr("95% Newcombe CI of the difference: ", "IC 95 % de Newcombe de la diferencia: ")}[{pp(c.low)}, {pp(c.high)}]{" "}
        {tr("points.", "puntos.")} {tr("Revenue per user: ", "Ingresos por usuario: ")}
        {money(c.arpuDifference)} [{money(c.arpuLow)}, {money(c.arpuHigh)}].
      </p>
    </div>
  );
}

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

const hasRevenue = (r: ExperimentResults) => r.arms.some((a) => a.revenue !== 0);

/**
 * The result in one or two short sentences, never more than the intervals support: conversion first, then what is known
 * about revenue. A winner that got worse on a guardrail says so in the same breath.
 */
export const callText = (r: ExperimentResults): string => {
  const { state, winner, variants } = r.verdict;
  const control = r.experiment.control;
  const arms = comparedArms(r.arms);
  const about = state === "better" ? arms.find((a) => a.variant === winner) : arms.length === 1 ? arms[0] : undefined;
  const revenue = () => {
    if (!about || !hasRevenue(r)) return "";
    const { arpuLow, arpuHigh } = about.vsControl;
    const name = about.variant;
    if (state === "better")
      return arpuLow > 0
        ? tr(" It earns more per user too.", " También ingresa más por usuario.")
        : arpuHigh < 0
          ? tr(" But it earns less per user.", " Pero ingresa menos por usuario.")
          : tr(" Whether it earns more is still unclear.", " Aún no está claro si ingresa más.");
    return arpuLow > 0
      ? tr(` ${name} earns more per user.`, ` ${name} ingresa más por usuario.`)
      : arpuHigh < 0
        ? tr(` ${name} earns less per user.`, ` ${name} ingresa menos por usuario.`)
        : "";
  };
  switch (state) {
    case "collecting":
      return tr("It is too early to call.", "Aún es pronto para dar un resultado.");
    case "srm":
      return tr("This run has no result: the traffic split is off.", "Esta ejecución no tiene resultado: el reparto falla.");
    case "inconclusive":
      return tr("No clear difference in conversion.", "Sin diferencia clara en la conversión.") + revenue();
    case "worse": {
      const worse = arms.filter((a) => variants[a.variant] === "worse").map((a) => a.variant);
      return (
        (worse.length > 0
          ? tr(`Worse than ${control}: ${worse.join(", ")}.`, `Peor que ${control}: ${worse.join(", ")}.`)
          : tr(`No variant beats ${control}.`, `Ninguna variante supera a ${control}.`)) + revenue()
      );
    }
    case "better": {
      const harmed = r.guardrails.filter((g) => winner !== null && g.worse.includes(winner)).map(guardrailLabel);
      return (
        (harmed.length > 0
          ? tr(
              `${winner ?? ""} converts better, but got worse on: ${harmed.join(", ")}.`,
              `${winner ?? ""} convierte mejor, pero empeora en: ${harmed.join(", ")}.`,
            )
          : tr(`${winner ?? ""} converts better.`, `${winner ?? ""} convierte mejor.`)) + revenue()
      );
    }
  }
};

const splitStats = (r: ExperimentResults) =>
  r.srm.checked
    ? `χ² = ${decimal(r.srm.chiSquare ?? 0, 2)}, p = ${r.srm.pValue !== null && r.srm.pValue < 0.0001 ? r.srm.pValue.toExponential(2) : decimal(r.srm.pValue ?? 1, 4)}`
    : tr("not checked yet", "aún sin comprobar");

const SplitTable = ({ r }: { r: ExperimentResults }) => (
  <>
    <h3>
      {tr("Expected vs. observed split", "Reparto esperado frente a observado")}{" "}
      <span className="muted small experiment-plain">{splitStats(r)}</span>
    </h3>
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
  </>
);

/** A split that is off breaks every other figure, so it comes before them. */
const SplitNotice = ({ r }: { r: ExperimentResults }) => (
  <div className="notice experiment-split" data-testid="split-check">
    <p role="alert">
      <strong>{tr("Sample ratio mismatch. ", "Descuadre del reparto. ")}</strong>
      {tr(
        `A split this far from the expected weights happens by chance less than ${decimal(r.srm.threshold * 100, 1)}% of the time. Check the flag rules and rollout, where the exposure is recorded, and whether a variant crashes or loads slower before the exposure is sent.`,
        `Un reparto tan alejado de los pesos esperados ocurre por azar menos del ${decimal(r.srm.threshold * 100, 1)} % de las veces. Revisa las reglas y el reparto del flag, dónde se registra la exposición y si una variante falla o tarda más en cargar antes de enviarla.`,
      )}
    </p>
    <SplitTable r={r} />
  </div>
);

const SplitNote = ({ r }: { r: ExperimentResults }) => {
  const shares = r.srm.variants.map((v) => decimal(v.observedShare * 100, 1)).join(" / ");
  return (
    <span data-testid="split-check">
      {r.srm.checked
        ? tr(
            `Traffic split ${shares}, as expected (p = ${decimal(r.srm.pValue ?? 1, 2)})`,
            `Reparto del tráfico ${shares}, como se esperaba (p = ${decimal(r.srm.pValue ?? 1, 2)})`,
          )
        : tr("Too few users to check the traffic split", "Muy pocos usuarios para comprobar el reparto del tráfico")}
    </span>
  );
};

const rateText = (v: { count: number; n: number; rate: number | null; low: number | null; high: number | null }) =>
  v.rate === null ? "—" : `${pct(v.rate)} [${pct(v.low ?? 0)}, ${pct(v.high ?? 0)}] · ${int(v.count)} / ${int(v.n)}`;

/** The name of a variant, saying which one is the control unless its name already does. */
const VariantName = ({ name, control }: { name: string; control: boolean }) => (
  <>
    <strong>{name}</strong>
    {control && name !== "control" && <span className="muted"> {tr("control", "control")}</span>}
  </>
);

/** Every figure of a guardrail, for its table and its download. */
const guardrailColumns = (g: GuardrailResult): Column<GuardrailVariant>[] => {
  const latency = g.type === "latency";
  const unit =
    g.unit === "payers"
      ? tr("refunded payers / payers", "pagadores reembolsados / pagadores")
      : latency
        ? tr("slow users / measured users", "usuarios lentos / usuarios medidos")
        : tr("users / exposed users", "usuarios / usuarios expuestos");
  return [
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
            render: (v: GuardrailVariant) => (v.p75 == null ? "—" : `${decimal(v.p75, 0)} ms`),
            csvLabel: "p75 (ms)",
            value: (v: GuardrailVariant) => v.p75,
          },
          {
            key: "p75d",
            label: tr("p75 vs. control", "p75 frente al control"),
            num: true,
            render: (v: GuardrailVariant) =>
              v.p75Difference == null ? "—" : `${v.p75Difference > 0 ? "+" : ""}${decimal(v.p75Difference, 0)} ms`,
            csvLabel: `${tr("p75 vs. control", "p75 frente al control")} (ms)`,
            value: (v: GuardrailVariant) => v.p75Difference,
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
            render: (v: GuardrailVariant) =>
              v.sessionRate == null ? "—" : `${pct(v.sessionRate)} · ${int(v.crashedSessions)} / ${int(v.sessions)}`,
            csvLabel: ratioHeader(tr("Crashed sessions", "Sesiones con cierre")),
            value: (v: GuardrailVariant) => v.sessionRate,
            extra: [
              {
                label: tr("Crashed sessions", "Sesiones con cierre"),
                value: (v: GuardrailVariant) => v.crashedSessions,
              },
              { label: tr("Sessions", "Sesiones"), value: (v: GuardrailVariant) => v.sessions },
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
};

const GuardrailOutcome = ({ v }: { v: GuardrailVariant }) => {
  if (!v.vsControl) return "—";
  const tone = v.worse ? "bad" : intervalTone(v.vsControl, "down");
  return (
    <>
      {tone === "bad" ? (
        <span className="status act">
          <LevelIcon level="act" size={12} />
          {tr("Worse", "Peor")}
        </span>
      ) : tone === "good" ? (
        tr("Better", "Mejor")
      ) : (
        tr("No clear change", "Sin cambio claro")
      )}
      {v.vsControl.lowSample && <span className="explore-detail">{tr("Small sample", "Muestra pequeña")}</span>}
    </>
  );
};

/** The figure of one variant, with its p75 under it when the guardrail is about latency. */
const GuardrailFigure = ({ v }: { v: GuardrailVariant | undefined }) => (
  <>
    {pct(v?.rate)}
    {typeof v?.p75 === "number" && <span className="explore-detail">{`p75 ${int(Math.round(v.p75))} ms`}</span>}
  </>
);

/** One guardrail: a line per variant, then today's exact figures behind a disclosure. */
const GuardrailRows = ({
  g,
  scale,
  labels,
  range,
}: {
  g: GuardrailResult;
  scale: [number, number];
  labels: { control: string; variant: string; interval: string; result: string };
  range?: DayRange;
}) => {
  const control = g.variants.find((v) => v.isControl);
  const others = g.variants.filter((v) => !v.isControl);
  const several = others.length > 1;
  const id = `guardrail-${g.type}${g.name ? `-${g.name}` : ""}`;
  const columns = guardrailColumns(g);
  return (
    <tbody data-testid={id} role="rowgroup">
      {others.map((v, i) => (
        <tr key={v.variant} role="row" className={i > 0 ? "continued" : undefined}>
          <td role="cell">
            {i === 0 && (
              <>
                <strong>{guardrailLabel(g)}</strong>
                {g.type === "latency" && (
                  <span className="explore-detail">
                    {tr(
                      `Share of users slower than ${int(Math.round(g.threshold ?? 0))} ms`,
                      `Usuarios más lentos que ${int(Math.round(g.threshold ?? 0))} ms`,
                    )}
                  </span>
                )}
              </>
            )}
          </td>
          <td role="cell" className="num" data-label={i === 0 ? labels.control : undefined}>
            {i === 0 && <GuardrailFigure v={control} />}
          </td>
          <td role="cell" className="num" data-label={several ? v.variant : labels.variant}>
            {several && <span className="experiment-wide">{v.variant} </span>}
            <GuardrailFigure v={v} />
          </td>
          <td role="cell" className="wide" data-label={labels.interval}>
            {v.vsControl ? (
              <Interval
                {...v.vsControl}
                point={v.vsControl.difference}
                scale={scale}
                tone={v.worse ? "bad" : intervalTone(v.vsControl, "down")}
                format={points}
              />
            ) : (
              "—"
            )}
          </td>
          <td role="cell" data-label={labels.result}>
            <GuardrailOutcome v={v} />
          </td>
        </tr>
      ))}
      <tr role="row" className="exact">
        <td role="cell" colSpan={5}>
          <details>
            <summary>{tr("Exact figures", "Cifras exactas")}</summary>
            <div className="tools">
              <CsvButton report={id} title={guardrailLabel(g)} columns={columns} rows={g.variants} range={range} />
            </div>
            {g.worse.length > 0 && (
              <p>{tr(`Significantly worse: ${g.worse.join(", ")}`, `Significativamente peor: ${g.worse.join(", ")}`)}</p>
            )}
            <DataTable rows={g.variants} columns={columns} />
          </details>
        </td>
      </tr>
    </tbody>
  );
};

const Guardrails = ({ r, range }: { r: ExperimentResults; range?: DayRange }) => {
  if (r.guardrails.length === 0) return null;
  const compared = r.guardrails.flatMap((g) => g.variants.flatMap((v) => (v.vsControl ? [v.vsControl] : [])));
  const names = r.experiment.variants.map((v) => v.name).filter((name) => name !== r.experiment.control);
  const labels = {
    control: tr("Control", "Control"),
    variant: names.length === 1 ? (names[0] as string) : tr("Variant", "Variante"),
    interval: tr("Difference in points, 95% interval", "Diferencia en puntos, intervalo del 95 %"),
    result: tr("Result", "Resultado"),
  };
  const worse = guardrailAlerts(r);
  return (
    <Section
      title={tr("Guardrails", "Métricas de protección")}
      note={
        r.srm.mismatch
          ? tr("Not reliable while the traffic split is off", "Poco fiables mientras falle el reparto del tráfico")
          : worse
            ? tr(`Clearly worse: ${worse}`, `Claramente peor: ${worse}`)
            : tr("None got clearly worse", "Ninguna ha empeorado con claridad")
      }
    >
      <TableViewport>
        <table className="stack experiment-guardrails" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">
                {tr("Must not get worse", "No debe empeorar")}
              </th>
              <th role="columnheader" scope="col" className="num">
                {labels.control}
              </th>
              <th role="columnheader" scope="col" className="num">
                {labels.variant}
              </th>
              <th role="columnheader" scope="col" className="wide">
                {labels.interval}
              </th>
              <th role="columnheader" scope="col">
                {labels.result}
              </th>
            </tr>
          </thead>
          {r.guardrails.map((g) => (
            <GuardrailRows
              key={`${g.type}:${g.name ?? ""}`}
              g={g}
              scale={intervalScale(compared)}
              labels={labels}
              range={range}
            />
          ))}
        </table>
      </TableViewport>
      <p className="muted small experiment-foot">
        {tr(
          "Counted from each user's first exposure until the run end or their conversion window. Guardrails are flagged as soon as they are significantly worse, before the verdict is mature, so a flag early in the run is a reason to look, not proof.",
          "Se cuentan desde la primera exposición de cada usuario hasta el fin de la ejecución o su ventana de conversión. Las métricas de protección se marcan en cuanto son significativamente peores, antes de que el veredicto sea firme, así que una marca al principio es un motivo para revisar, no una prueba.",
        )}
      </p>
    </Section>
  );
};

const Verdict = ({ r, decided }: { r: ExperimentResults; decided: boolean }) => {
  const arms = comparedArms(r.arms);
  const control = r.arms.find((a) => a.isControl);
  const reasons = r.verdict.reasons.filter((x) => x !== "srm");
  return (
    <section className="sec" data-testid="verdict" aria-live="polite">
      <h2 className="experiment-call">{callText(r)}</h2>
      {r.verdict.state !== "srm" && arms.length > 0 && (
        <div className="experiment-effects">
          <Effect
            title={
              <>
                {tr("Users who reach", "Usuarios que llegan a")} <code>{r.experiment.goal}</code>
              </>
            }
            arms={arms}
            decided={decided}
            bounds={(c) => ({ low: c.low, high: c.high, point: c.difference })}
            format={(n, long) => (long ? tr(`${points(n)} points`, `${points(n)} puntos`) : points(n))}
            detail={(a) =>
              tr(
                `${pct(control?.rate)} on ${a.vsControl.control}, ${pct(a.rate)} on ${a.variant}.`,
                `${pct(control?.rate)} en ${a.vsControl.control}, ${pct(a.rate)} en ${a.variant}.`,
              )
            }
          />
          {hasRevenue(r) ? (
            <Effect
              title={tr("Revenue per user", "Ingresos por usuario")}
              arms={arms}
              decided={decided}
              bounds={(c) => ({ low: c.arpuLow, high: c.arpuHigh, point: c.arpuDifference })}
              format={(n) => dollars(n)}
              detail={(a) =>
                tr(
                  `${money(control?.arpu)} on ${a.vsControl.control}, ${money(a.arpu)} on ${a.variant}.`,
                  `${money(control?.arpu)} en ${a.vsControl.control}, ${money(a.arpu)} en ${a.variant}.`,
                )
              }
            />
          ) : (
            <div>
              <h3>{tr("Revenue per user", "Ingresos por usuario")}</h3>
              <p className="sub">
                {tr("No production revenue in this run yet.", "Esta ejecución aún no tiene ingresos de producción.")}
              </p>
            </div>
          )}
        </div>
      )}
      <div className="experiment-why">
        <p>
          <strong>{VERDICT_LABEL[r.verdict.state]}</strong> <span className="tag">{VERDICT_BADGE[r.verdict.state]}</span>
        </p>
        <p>{verdictText(r)}</p>
        {reasons.length > 0 && (
          <ul>
            {reasons.map((reason) => (
              <li key={reason}>{reasonText(reason, r)}</li>
            ))}
          </ul>
        )}
        <p className="sub">
          {r.run.start === null
            ? tr("Not started.", "Sin empezar.")
            : r.run.end !== null
              ? tr(
                  `Run from ${date(r.run.start)} to ${date(r.run.end)}, ${decimal(r.run.elapsedDays, 1)} days.`,
                  `Ejecución desde ${date(r.run.start)} hasta ${date(r.run.end)}, ${decimal(r.run.elapsedDays, 1)} días.`,
                )
              : tr(
                  `Run from ${date(r.run.start)}, ${decimal(r.run.elapsedDays, 1)} days.`,
                  `Ejecución desde ${date(r.run.start)}, ${decimal(r.run.elapsedDays, 1)} días.`,
                )}
        </p>
      </div>
    </section>
  );
};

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

  const expected = new Map(r.srm.variants.map((v) => [v.variant, v.expectedUsers]));
  const crossovers = r.arms.reduce((sum, a) => sum + (a.crossovers ?? 0), 0);
  const verdictColumn = armColumns.filter((c) => c.key === "verdict");
  const columns: Column<ExperimentArm>[] = [
    {
      key: "variant",
      label: tr("Variant", "Variante"),
      render: (a) => <VariantName name={a.variant} control={a.isControl ?? false} />,
    },
    { key: "users", label: tr("Users", "Usuarios"), num: true, render: (a) => int(a.users) },
    {
      key: "expected",
      label: tr("Expected", "Esperados"),
      num: true,
      render: (a) => (expected.has(a.variant) ? int(Math.round(expected.get(a.variant) ?? 0)) : "—"),
    },
    { key: "converted", label: tr("Converted", "Convertidos"), num: true, render: (a) => int(a.converted) },
    { key: "rate", label: tr("Rate", "Tasa"), num: true, render: (a) => pct(a.rate) },
    {
      key: "interval",
      label: tr("95% interval", "Intervalo del 95 %"),
      num: true,
      render: (a) => tr(`${pct(a.low)} to ${pct(a.high)}`, `de ${pct(a.low)} a ${pct(a.high)}`),
    },
    { key: "arpu", label: tr("Revenue per user", "Ingresos por usuario"), num: true, render: (a) => money(a.arpu) },
    ...verdictColumn,
  ];
  const title = tr("Conversion by variant", "Conversión por variante");
  return (
    <>
      {r.srm.mismatch && <SplitNotice r={r} />}
      <Verdict r={r} decided={decided} />
      <div data-testid="variants">
        <Section
          title={tr("Variants", "Variantes")}
          note={r.srm.mismatch ? undefined : <SplitNote r={r} />}
          tools={
            <CsvButton report={`experiment-${r.experiment.key}`} title={title} columns={armColumns} rows={r.arms} range={range} />
          }
        >
          <DataTable rows={r.arms} columns={columns} />
          {crossovers > 0 && (
            <p className="muted small experiment-foot">
              {int(crossovers)}{" "}
              {tr(
                "users later saw another variant. They stay in their first variant.",
                "usuarios vieron después otra variante. Se quedan en la primera.",
              )}
            </p>
          )}
          <details className="experiment-exact">
            <summary>{tr("Exact figures", "Cifras exactas")}</summary>
            <DataTable rows={r.arms} columns={armColumns.filter((c) => c.key !== "verdict")} />
            {!r.srm.mismatch && <SplitTable r={r} />}
          </details>
        </Section>
      </div>
      <Guardrails r={r} range={range} />
      <Definitions
        inline
        metrics={[
          "experimentConversion",
          "experimentDifference",
          "experimentSrm",
          "experimentVerdict",
          ...(r.guardrails.length > 0 ? (["experimentGuardrails"] as const) : []),
        ]}
      >
        <p>
          {tr(
            "Points and pp are percentage points. Intervals assume random assignment and a fixed horizon, with no correction for several variants.",
            "Los puntos y pp son puntos porcentuales. Los intervalos suponen asignación aleatoria y horizonte fijo, sin corrección por varias variantes.",
          )}
        </p>
      </Definitions>
    </>
  );
};

const BackLink = ({ appId }: { appId: string }) => (
  <a className="explore-back" href={`#/apps/${appId}/experiments`}>
    {tr("← All experiments", "← Todos los experimentos")}
  </a>
);

const Problem = ({ children, retry }: { children: ReactNode; retry: () => void }) => (
  <div className="error-box" role="alert">
    {children}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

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
      setDeleting(false);
      setBusy(false);
    }
  };
  const split = current.variants.map((v) => `${v.name} ${decimal(v.weight, Number.isInteger(v.weight) ? 0 : 1)}`).join(" / ");

  return (
    <div className="stack">
      <div className="explore-intro">
        <BackLink appId={appId} />
        <div className="explore-head">
          <h2 className="explore-title">{current.name}</h2>
          {canWrite && (
            <span className="explore-actions">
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
              <button type="button" className="quiet explore-danger" disabled={busy} onClick={() => setDeleting(true)}>
                {tr("Delete", "Borrar")}
              </button>
            </span>
          )}
        </div>
        {current.hypothesis && <p className="explore-lead">{current.hypothesis}</p>}
        <p className="sub">
          <code>{current.key}</code>, {tr("goal", "objetivo")} <code>{current.goal}</code>
          {current.windowHours !== null &&
            tr(`, counted for ${current.windowHours} hours`, `, contado durante ${current.windowHours} horas`)}
          . {tr(`Split ${split}`, `Reparto ${split}`)}
          {current.control !== "control" && tr(`, control is ${current.control}`, `, el control es ${current.control}`)}.
        </p>
        <p className="sub">
          {stateText(current)}
          {current.start !== null && `. ${tr("Planned start", "Inicio previsto")} ${date(current.start)}`}
          {current.end !== null && `. ${tr("Planned end", "Fin previsto")} ${date(current.end)}`}.
        </p>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
      </div>
      {results.error && <Problem retry={results.reload}>{results.error}</Problem>}
      {!results.data && !results.error && (
        <div className="sec">
          <Loading rows={3} height={96} />
        </div>
      )}
      {results.data && (
        <div className={`stack experiment-results${results.loading ? " loading" : ""}`}>
          <ResultsView r={results.data} />
        </div>
      )}
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${current.name}"?`, `¿Borrar «${current.name}»?`)}</h2>
          <p>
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
  const { data, error, reload } = useApi<SavedExperiment>(isNew ? null : `${base(appId)}/${encodeURIComponent(id)}`);
  if ((isNew || editing) && !canWrite)
    return (
      <div className="notice">
        {tr(
          "Only people who can edit can create or change experiments.",
          "Solo quien puede editar puede crear o cambiar experimentos.",
        )}
      </div>
    );
  if (isNew) return <ExperimentEditor appId={appId} experiment={null} />;
  if (error)
    return (
      <>
        <BackLink appId={appId} />
        <Problem retry={reload}>{error}</Problem>
      </>
    );
  if (!data || data.id !== id) return <Loading rows={4} height={72} />;
  return editing ? (
    <ExperimentEditor key={data.id} appId={appId} experiment={data} />
  ) : (
    <ExperimentDetail key={data.id} appId={appId} experiment={data} days={days} />
  );
};

// ───────── List ─────────

const listColumns = (appId: string): Column<SavedExperiment>[] => [
  {
    key: "name",
    label: tr("Experiment", "Experimento"),
    render: (e) => (
      <>
        <a className="go" href={`#${experimentPath(appId, e.id)}`}>
          {e.name}
        </a>
        {e.hypothesis && <p className="explore-detail">{e.hypothesis}</p>}
      </>
    ),
  },
  { key: "state", label: tr("State", "Estado"), render: (e) => stateText(e) },
  { key: "key", label: "Flag", render: (e) => <code>{e.key}</code> },
  { key: "goal", label: tr("Goal", "Objetivo"), render: (e) => <code>{e.goal}</code> },
  { key: "variants", label: tr("Variants", "Variantes"), render: (e) => e.variants.map((v) => v.name).join(" / ") },
];

const ExperimentList = ({ appId }: { appId: string }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<{ experiments: SavedExperiment[] }>(base(appId));
  const list = data?.experiments;
  const running = tr("Running", "En curso");
  const groups = [
    { title: running, rows: list?.filter((e) => e.status === "running") },
    { title: tr("Not started", "Sin empezar"), rows: list?.filter((e) => e.status === "draft") },
    { title: tr("Finished", "Terminados"), rows: list?.filter((e) => e.status === "stopped") },
  ];
  return (
    <>
      {canWrite && (
        <PageAction>
          <button type="button" className="primary" onClick={() => go(`/apps/${appId}/experiments/new`)}>
            {tr("New experiment", "Nuevo experimento")}
          </button>
        </PageAction>
      )}
      {error && <Problem retry={reload}>{error}</Problem>}
      {!data && !error && (
        <Section title={running}>
          <Loading rows={3} height={56} />
        </Section>
      )}
      {list?.length === 0 && (
        <Section title={tr("Saved experiments", "Experimentos guardados")}>
          <div className="empty">
            <p>{tr("No saved experiments yet.", "Todavía no hay experimentos guardados.")}</p>
            <p>
              {tr(
                "A saved experiment keeps its flag, variants, expected split, goal and run dates, checks the traffic split and only calls a result when the data is mature.",
                "Un experimento guardado conserva su flag, variantes, reparto esperado, objetivo y fechas, comprueba el reparto del tráfico y solo da un resultado cuando los datos son suficientes.",
              )}
            </p>
          </div>
        </Section>
      )}
      {groups.map(
        ({ title, rows }) =>
          rows &&
          rows.length > 0 && (
            <Section key={title} title={title} className="experiment-list">
              <DataTable rows={rows} columns={listColumns(appId)} limit={10} />
            </Section>
          ),
      )}
    </>
  );
};

// ───────── Ad-hoc comparison ─────────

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

const AdHoc = ({ app, days }: Pick<TabProps, "app" | "days">) => {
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

export function ExperimentsTab({ app, days, sub }: TabProps) {
  if (sub[0]) return <ExperimentPage key={sub.join("/")} appId={app.id} id={sub[0]} editing={sub[1] === "edit"} days={days} />;
  return (
    <div className="stack">
      <ExperimentList appId={app.id} />
      <AdHoc app={app} days={days} />
    </div>
  );
}
