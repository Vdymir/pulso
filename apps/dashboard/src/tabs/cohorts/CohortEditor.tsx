// Creates or edits a cohort, with a live count of its members.
import { useEffect, useId, useRef, useState } from "react";
import { api, type Cohort, type CohortDefinition, type CohortInput, type CohortMembership } from "../../api.ts";
import { ago } from "../../format.ts";
import { go, useExtra } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { userPath } from "../Sessions.tsx";
import {
  blankCondition,
  blankDraft,
  type ConditionType,
  type Draft,
  type DraftCondition,
  draftOf,
  OPS,
  toInput,
  TYPE_LABEL,
  wholeDays,
} from "./conditions.ts";
import { base, cohortPath, errorText, isMembership, listPath, sizeText } from "./common.tsx";

/** One condition as a sentence with its controls inside, such as "[did] [the event] [purchase] [3] or more times…". */
const ConditionFields = ({
  condition: c,
  index,
  onChange,
  onRemove,
  removable,
}: {
  condition: DraftCondition;
  index: number;
  onChange: (next: DraftCondition) => void;
  onRemove: () => void;
  removable: boolean;
}) => {
  const [filtering, setFiltering] = useState(false);
  const set = (next: Partial<DraftCondition>) => onChange({ ...c, ...next });
  const label = `${tr("Condition", "Condición")} ${index + 1}`;
  const named = (text: string) => `${label} · ${text}`;
  const filtered = filtering || c.whereKey !== "" || c.whereValue !== "";
  const days = (
    <input
      type="number"
      className="explore-number"
      min={1}
      max={365}
      value={c.days}
      aria-label={named(tr("Days", "Días"))}
      onChange={(e) => set({ days: e.target.value })}
    />
  );
  return (
    <div className="explore-rule" role="group" aria-label={label}>
      <span className="explore-rule-name">{label}</span>
      <div className="explore-where">
        <div className="explore-sentence">
          <select
            value={c.type}
            aria-label={named(tr("Type", "Tipo"))}
            onChange={(e) => {
              setFiltering(false);
              onChange(blankCondition(e.target.value as ConditionType));
            }}
          >
            {(Object.keys(TYPE_LABEL) as ConditionType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
          {c.type === "trait" && (
            <input
              value={c.key}
              maxLength={64}
              placeholder="plan"
              aria-label={named(tr("Trait", "Rasgo"))}
              onChange={(e) => set({ key: e.target.value })}
            />
          )}
          <select value={c.op} aria-label={named(tr("Comparison", "Comparación"))} onChange={(e) => set({ op: e.target.value })}>
            {Object.entries(OPS[c.type]).map(([op, text]) => (
              <option key={op} value={op}>
                {text}
              </option>
            ))}
          </select>
          {c.type === "trait" && c.op !== "exists" && c.op !== "not_exists" && (
            <input
              value={c.value}
              maxLength={200}
              placeholder={c.op === "gt" || c.op === "lt" ? "18" : "pro"}
              inputMode={c.op === "gt" || c.op === "lt" ? "decimal" : undefined}
              aria-label={named(tr("Value", "Valor"))}
              onChange={(e) => set({ value: e.target.value })}
            />
          )}
          {(c.type === "platform" || c.type === "app_version") && (
            <input
              value={c.value}
              maxLength={40}
              placeholder={c.type === "platform" ? "ios" : "1.2.0"}
              aria-label={named(tr("Value", "Valor"))}
              onChange={(e) => set({ value: e.target.value })}
            />
          )}
          {c.type === "first_seen" && (
            <>
              {days} <span>{c.op === "before" ? tr("days ago", "días") : tr("days", "días")}</span>
            </>
          )}
          {c.type === "revenue" && (
            <>
              <span>{tr("in the last", "en los últimos")}</span> {days} <span>{tr("days", "días")}</span>
            </>
          )}
          {c.type === "event" && (
            <>
              <select
                value={c.kind}
                aria-label={named(tr("Kind", "Clase"))}
                onChange={(e) => set({ kind: e.target.value as "track" | "screen" })}
              >
                <option value="track">{tr("the event", "el evento")}</option>
                <option value="screen">{tr("the screen", "la pantalla")}</option>
              </select>
              <input
                value={c.name}
                maxLength={120}
                placeholder="purchase"
                aria-label={named(
                  c.kind === "screen" ? tr("Screen name", "Nombre de la pantalla") : tr("Event name", "Nombre del evento"),
                )}
                onChange={(e) => set({ name: e.target.value })}
              />
              <input
                type="number"
                className="explore-number"
                min={1}
                max={10000}
                value={c.count}
                aria-label={named(tr("Times", "Veces"))}
                onChange={(e) => set({ count: e.target.value })}
              />
              <span>{tr("or more times in the last", "veces o más en los últimos")}</span> {days}{" "}
              <span>{tr("days", "días")}</span>
            </>
          )}
        </div>
        {c.type === "event" && filtered && (
          <div className="explore-sentence">
            <span>{tr("where", "donde")}</span>
            <input
              value={c.whereKey}
              maxLength={64}
              placeholder={tr("property", "propiedad")}
              aria-label={named(tr("Property (optional)", "Propiedad (opcional)"))}
              onChange={(e) => set({ whereKey: e.target.value })}
            />
            <span>{tr("is", "es")}</span>
            <input
              value={c.whereValue}
              maxLength={200}
              placeholder={tr("value", "valor")}
              aria-label={named(tr("Property value", "Valor de la propiedad"))}
              onChange={(e) => set({ whereValue: e.target.value })}
            />
            <button
              type="button"
              className="quiet"
              aria-label={named(tr("Remove filter", "Quitar filtro"))}
              onClick={() => {
                setFiltering(false);
                set({ whereKey: "", whereValue: "" });
              }}
            >
              {tr("Remove", "Quitar")}
            </button>
          </div>
        )}
        {c.type === "event" && !filtered && (
          <button type="button" className="link-button" onClick={() => setFiltering(true)}>
            {tr("+ Filter by property", "+ Filtrar por propiedad")}
          </button>
        )}
      </div>
      {removable && (
        <button
          type="button"
          className="quiet"
          onClick={onRemove}
          aria-label={tr(`Remove ${label.toLowerCase()}`, `Quitar ${label.toLowerCase()}`)}
        >
          {tr("Remove", "Quitar")}
        </button>
      )}
    </div>
  );
};

const MAX_CONDITIONS = 10;
/** How long someone stops typing before the count is asked for again. */
const SETTLE = 500;

/** The definition of a draft that could be saved, whether or not it has a name yet. */
export const definitionOf = (draft: Draft): CohortDefinition | null => {
  const checked = toInput({ ...draft, name: draft.name || "-" });
  return "input" in checked ? checked.input.definition : null;
};

/** Which condition stops a draft from being saved, or -1 when the problem is not in one of them. */
export const badCondition = (draft: Draft) =>
  draft.conditions.findIndex((condition) => !definitionOf({ ...draft, activeDays: "1", conditions: [condition] }));

/** How many people the draft matches while it is being written. */
const LiveCount = ({ appId, definition }: { appId: string; definition: CohortDefinition | null }) => {
  const text = definition && JSON.stringify(definition);
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), SETTLE);
    return () => clearTimeout(timer);
  }, [text]);
  const current = settled === text ? settled : null;
  const answer = useExtra(current ? `${base(appId)}/preview` : null, isMembership, {
    definition: current ? JSON.parse(current) : null,
    limit: 10,
  });
  return (
    <p className={answer.data ? "cohort-count" : "sub"} aria-live="polite">
      {!text
        ? tr(
            "Complete the conditions to see how many people match.",
            "Completa las condiciones para ver cuántas personas las cumplen.",
          )
        : answer.data
          ? sizeText(answer.data)
          : current && answer.failed
            ? tr(
                "Could not count them. Use Preview to try again.",
                "No se pudieron contar. Usa Vista previa para intentarlo otra vez.",
              )
            : tr("Counting…", "Contando…")}
    </p>
  );
};

export const CohortEditor = ({ appId, cohort }: { appId: string; cohort: Cohort | null }) => {
  const [draft, setDraft] = useState<Draft>(() => (cohort ? draftOf(cohort) : blankDraft()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<CohortMembership | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const titleId = useId();
  const update = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
    setPreview(null);
  };
  const setCondition = (i: number, next: DraftCondition | null) =>
    update({
      conditions:
        next === null ? draft.conditions.filter((_, j) => j !== i) : draft.conditions.map((c, j) => (j === i ? next : c)),
    });

  /** Moves the focus to the first field that has to change, so the message at the end is not the only clue. */
  const focusProblem = () => {
    const el = form.current;
    if (!el) return;
    if (!draft.name.trim()) return el.querySelector<HTMLElement>("[data-field=name]")?.focus();
    if (wholeDays(draft.activeDays) === null) return el.querySelector<HTMLElement>("[data-field=active]")?.focus();
    const inputs = [...(el.querySelectorAll(".explore-rule")[badCondition(draft)]?.querySelectorAll("input") ?? [])];
    (inputs.find((input) => input.value.trim() === "" || !input.checkValidity()) ?? inputs[0])?.focus();
  };

  const run = async (action: (input: CohortInput) => Promise<void>) => {
    const checked = toInput(draft);
    if ("problem" in checked) {
      setError(checked.problem);
      return focusProblem();
    }
    setBusy(true);
    setError(null);
    try {
      await action(checked.input);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async (input) => {
      const saved = await api<Cohort>(cohort ? `${base(appId)}/${encodeURIComponent(cohort.id)}` : base(appId), {
        method: cohort ? "PUT" : "POST",
        body: input,
      });
      go(cohortPath(appId, saved.id));
    });
  const runPreview = () =>
    run(async (input) => {
      setPreview(
        await api<CohortMembership>(`${base(appId)}/preview`, {
          method: "POST",
          body: { definition: input.definition, limit: 10 },
        }),
      );
    });

  return (
    <form
      ref={form}
      className="card cohort-form"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      <h2 id={titleId}>{cohort ? tr("Edit cohort", "Editar cohorte") : tr("New cohort", "Nueva cohorte")}</h2>
      <div className="cohort-fields">
        <div className="explore-fields">
          <label className="field">
            <span>{tr("Name", "Nombre")}</span>
            <input
              data-field="name"
              value={draft.name}
              maxLength={80}
              required
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{tr("Description (optional)", "Descripción (opcional)")}</span>
            <input value={draft.description} maxLength={500} onChange={(e) => update({ description: e.target.value })} />
          </label>
        </div>
        <div className="explore-rules">
          <div className="explore-sentence">
            <span>{tr("Users active in the last", "Usuarios activos en los últimos")}</span>
            <input
              data-field="active"
              type="number"
              className="explore-number"
              min={1}
              max={365}
              value={draft.activeDays}
              aria-label={tr("Active in the last (days)", "Activos en los últimos (días)")}
              onChange={(e) => update({ activeDays: e.target.value })}
            />
            <span>{tr("days who match", "días que cumplen")}</span>
            <select
              value={draft.match}
              aria-label={tr("Match", "Cumplir")}
              onChange={(e) => update({ match: e.target.value as "all" | "any" })}
            >
              <option value="all">{tr("all", "todas")}</option>
              <option value="any">{tr("any", "alguna de")}</option>
            </select>
            <span>{tr("of these conditions:", "estas condiciones:")}</span>
          </div>
          {draft.conditions.map((c, i) => (
            <ConditionFields
              key={i}
              condition={c}
              index={i}
              removable={draft.conditions.length > 1}
              onChange={(next) => setCondition(i, next)}
              onRemove={() => setCondition(i, null)}
            />
          ))}
          {draft.conditions.length < MAX_CONDITIONS && (
            <div>
              <button type="button" onClick={() => update({ conditions: [...draft.conditions, blankCondition()] })}>
                {tr("Add condition", "Añadir condición")}
              </button>
            </div>
          )}
        </div>
      </div>
      <aside className="cohort-live" aria-label={tr("Who matches now", "Quién las cumple ahora")}>
        <h3>{tr("Who matches now", "Quién las cumple ahora")}</h3>
        {preview ? (
          <>
            <p className="cohort-count">{sizeText(preview)}</p>
            <ul>
              {preview.members.map((m) => (
                <li key={m.userKey}>
                  <a className="go" href={`#${userPath(appId, m.userKey)}`}>
                    <code>{m.userKey}</code>
                  </a>
                  <span className="muted">{ago(m.lastSeen)}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <LiveCount appId={appId} definition={definitionOf(draft)} />
        )}
      </aside>
      <div className="cohort-end">
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        <div className="row">
          <button type="submit" className="primary" aria-disabled={busy}>
            {busy
              ? tr("Saving…", "Guardando…")
              : cohort
                ? tr("Save cohort", "Guardar cohorte")
                : tr("Create cohort", "Crear cohorte")}
          </button>
          <button type="button" disabled={busy} onClick={() => void runPreview()}>
            {tr("Preview", "Vista previa")}
          </button>
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => go(cohort ? cohortPath(appId, cohort.id) : listPath(appId))}
          >
            {tr("Cancel", "Cancelar")}
          </button>
        </div>
      </div>
    </form>
  );
};
