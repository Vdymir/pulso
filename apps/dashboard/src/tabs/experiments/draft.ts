// The editable copy of an experiment, its checks and the API input it becomes.
import type { ExperimentInput, ExperimentStatus, Flag, Guardrail, SavedExperiment } from "../../api.ts";
import { tr } from "../../locale.ts";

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
export const checkDraft = (d: Draft): { input: ExperimentInput } | { problem: string; field: string } => {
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

export const inputOf = (e: SavedExperiment, status: ExperimentStatus): ExperimentInput => ({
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
