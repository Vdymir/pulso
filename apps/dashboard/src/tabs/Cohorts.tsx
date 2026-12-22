import "../styles/explore.css";
import { useEffect, useId, useRef, useState } from "react";
import { Dialog } from "../Dialog.tsx";
import {
  api,
  type Cohort,
  type CohortCondition,
  type CohortDefinition,
  type CohortInput,
  type CohortMembership,
} from "../api.ts";
import { DataTable } from "../charts.tsx";
import { ago, date, int, pct } from "../format.ts";
import { go, useApi, useExtra } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, PageAction, Readings, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { userPath } from "./Sessions.tsx";

// Saved dynamic cohorts, shown inside the Users section: a list in its own tab, links beside the people, and one page
// per cohort at #/apps/:appId/users/cohorts/:cohortId (or /new). Members are computed by the server on read.

type ConditionType = CohortCondition["type"];

/** Editable condition: every field as typed, converted and checked by `toInput`. */
export interface DraftCondition {
  type: ConditionType;
  op: string;
  key: string;
  value: string;
  kind: "track" | "screen";
  name: string;
  count: string;
  days: string;
  whereKey: string;
  whereValue: string;
}

export interface Draft {
  name: string;
  description: string;
  match: "all" | "any";
  activeDays: string;
  conditions: DraftCondition[];
}

const TYPE_LABEL: Record<ConditionType, string> = {
  trait: tr("User trait", "Rasgo del usuario"),
  platform: tr("Platform", "Plataforma"),
  app_version: tr("App version", "Versión de la app"),
  first_seen: tr("First seen", "Primera vez"),
  event: tr("Event", "Evento"),
  revenue: tr("Purchase", "Compra"),
};

const OPS: Record<ConditionType, Record<string, string>> = {
  trait: {
    eq: tr("is", "es"),
    neq: tr("is not", "no es"),
    contains: tr("contains", "contiene"),
    gt: tr("is greater than", "es mayor que"),
    lt: tr("is less than", "es menor que"),
    exists: tr("is set", "está definido"),
    not_exists: tr("is not set", "no está definido"),
  },
  platform: { eq: tr("is", "es"), neq: tr("is not", "no es") },
  app_version: { eq: tr("is", "es"), neq: tr("is not", "no es") },
  first_seen: { within: tr("in the last", "en los últimos"), before: tr("more than", "hace más de") },
  event: { did: tr("did", "hizo"), did_not: tr("did not do", "no hizo") },
  revenue: { paid: tr("paid", "pagó"), not_paid: tr("did not pay", "no pagó") },
};

const blankCondition = (type: ConditionType = "event"): DraftCondition => ({
  type,
  op: Object.keys(OPS[type])[0] as string,
  key: "",
  value: "",
  kind: "track",
  name: "",
  count: "1",
  days: "30",
  whereKey: "",
  whereValue: "",
});

export const blankDraft = (): Draft => ({
  name: "",
  description: "",
  match: "all",
  activeDays: "30",
  conditions: [blankCondition()],
});

export const draftOf = (cohort: CohortInput): Draft => ({
  name: cohort.name,
  description: cohort.description,
  match: cohort.definition.match,
  activeDays: String(cohort.definition.activeDays),
  conditions: cohort.definition.conditions.map((c) => {
    const d = { ...blankCondition(c.type), op: c.op };
    switch (c.type) {
      case "trait":
        return { ...d, key: c.key, value: c.value === undefined ? "" : String(c.value) };
      case "platform":
      case "app_version":
        return { ...d, value: c.value };
      case "first_seen":
      case "revenue":
        return { ...d, days: String(c.days) };
      case "event":
        return {
          ...d,
          kind: c.kind,
          name: c.name,
          count: String(c.count),
          days: String(c.days),
          whereKey: c.where?.key ?? "",
          whereValue: c.where?.value ?? "",
        };
    }
  }),
});

const KEY = /^[A-Za-z0-9_:$@-][A-Za-z0-9_.:$@-]{0,63}$/;
const wholeDays = (raw: string) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : null;
};

/** Converts a draft into the API body, or explains the first problem. */
export const toInput = (draft: Draft): { input: CohortInput } | { problem: string } => {
  const name = draft.name.trim();
  if (!name) return { problem: tr("Give the cohort a name.", "Ponle un nombre a la cohorte.") };
  const activeDays = wholeDays(draft.activeDays);
  if (activeDays === null)
    return {
      problem: tr(
        "Active users must be from the last 1 to 365 days.",
        "Los usuarios activos deben ser de los últimos 1 a 365 días.",
      ),
    };
  if (draft.conditions.length === 0) return { problem: tr("Add at least one condition.", "Añade al menos una condición.") };
  const conditions: CohortCondition[] = [];
  for (const [i, c] of draft.conditions.entries()) {
    const at = (text: string) => ({ problem: `${tr("Condition", "Condición")} ${i + 1}: ${text}` });
    const days = wholeDays(c.days);
    const badDays = at(tr("use 1 to 365 days.", "usa de 1 a 365 días."));
    switch (c.type) {
      case "trait": {
        const key = c.key.trim();
        if (!KEY.test(key))
          return at(
            tr(
              "enter a trait name (letters, digits, _ . : $ @ -).",
              "escribe el nombre del rasgo (letras, números, _ . : $ @ -).",
            ),
          );
        const op = c.op as "eq" | "neq" | "contains" | "gt" | "lt" | "exists" | "not_exists";
        if (op === "exists" || op === "not_exists") {
          conditions.push({ type: "trait", key, op });
          break;
        }
        const raw = c.value.trim();
        if (!raw) return at(tr("enter a value.", "escribe un valor."));
        if (op === "gt" || op === "lt") {
          const n = Number(raw);
          if (!Number.isFinite(n)) return at(tr("enter a number.", "escribe un número."));
          conditions.push({ type: "trait", key, op, value: n });
        } else conditions.push({ type: "trait", key, op, value: raw });
        break;
      }
      case "platform":
      case "app_version": {
        const value = c.value.trim();
        if (!value) return at(tr("enter a value.", "escribe un valor."));
        conditions.push({ type: c.type, op: c.op as "eq" | "neq", value });
        break;
      }
      case "first_seen":
        if (days === null) return badDays;
        conditions.push({ type: "first_seen", op: c.op as "within" | "before", days });
        break;
      case "revenue":
        if (days === null) return badDays;
        conditions.push({ type: "revenue", op: c.op as "paid" | "not_paid", days });
        break;
      case "event": {
        const name = c.name.trim();
        if (!name) return at(tr("enter the event name.", "escribe el nombre del evento."));
        const count = Number(c.count);
        if (!Number.isInteger(count) || count < 1 || count > 10_000)
          return at(tr("the count must be from 1 to 10,000.", "las veces deben ser de 1 a 10.000."));
        if (days === null) return badDays;
        const whereKey = c.whereKey.trim();
        const whereValue = c.whereValue.trim();
        if (whereKey && !KEY.test(whereKey))
          return at(tr("the property name is not valid.", "el nombre de la propiedad no es válido."));
        if (!!whereKey !== !!whereValue)
          return at(tr("enter both the property and its value, or neither.", "escribe la propiedad y su valor, o ninguno."));
        conditions.push({
          type: "event",
          op: c.op as "did" | "did_not",
          kind: c.kind,
          name,
          count,
          days,
          ...(whereKey ? { where: { key: whereKey, value: whereValue } } : {}),
        });
        break;
      }
    }
  }
  return { input: { name, description: draft.description.trim(), definition: { match: draft.match, activeDays, conditions } } };
};

const inDays = (days: number) => tr(`in the last ${days} days`, `en los últimos ${days} días`);

/** One-line, human description of a condition. */
export const describeCondition = (c: CohortCondition): string => {
  switch (c.type) {
    case "trait":
      if (c.op === "exists") return tr(`Trait ${c.key} is set`, `El rasgo ${c.key} está definido`);
      if (c.op === "not_exists") return tr(`Trait ${c.key} is not set`, `El rasgo ${c.key} no está definido`);
      return `${tr("Trait", "Rasgo")} ${c.key} ${OPS.trait[c.op]} ${String(c.value)}`;
    case "platform":
    case "app_version":
      return `${TYPE_LABEL[c.type]} ${OPS[c.type][c.op]} ${c.value}`;
    case "first_seen":
      return c.op === "within"
        ? tr(`First seen in the last ${c.days} days`, `Primera vez en los últimos ${c.days} días`)
        : tr(`First seen more than ${c.days} days ago`, `Primera vez hace más de ${c.days} días`);
    case "revenue":
      return c.op === "paid"
        ? tr(`Paid ${inDays(c.days)}`, `Pagó ${inDays(c.days)}`)
        : tr(`Did not pay ${inDays(c.days)}`, `No pagó ${inDays(c.days)}`);
    case "event": {
      const where = c.where ? ` (${c.where.key} = ${c.where.value})` : "";
      const what = `${c.kind === "screen" ? tr("screen ", "la pantalla ") : ""}${c.name}${where}`;
      if (c.op === "did")
        return c.count > 1
          ? tr(
              `Did ${what} at least ${c.count} times ${inDays(c.days)}`,
              `Hizo ${what} al menos ${c.count} veces ${inDays(c.days)}`,
            )
          : tr(`Did ${what} ${inDays(c.days)}`, `Hizo ${what} ${inDays(c.days)}`);
      return c.count > 1
        ? tr(
            `Did ${what} fewer than ${c.count} times ${inDays(c.days)}`,
            `Hizo ${what} menos de ${c.count} veces ${inDays(c.days)}`,
          )
        : tr(`Did not do ${what} ${inDays(c.days)}`, `No hizo ${what} ${inDays(c.days)}`);
    }
  }
};

export const describeDefinition = (d: CohortDefinition) =>
  tr(
    `Users active in the last ${d.activeDays} days who match ${d.match === "all" ? "all" : "any"} of:`,
    `Usuarios activos en los últimos ${d.activeDays} días que cumplen ${d.match === "all" ? "todas" : "alguna"} de estas condiciones:`,
  );

/** Every condition of a cohort in one line. */
const summaryOf = (d: CohortDefinition) =>
  d.conditions.map(describeCondition).join(d.match === "all" ? " · " : tr(" or ", " o "));

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const base = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/cohorts`;
const listPath = (appId: string) => `/apps/${appId}/users/cohorts`;
const cohortPath = (appId: string, id: string) => `${listPath(appId)}/${encodeURIComponent(id)}`;

const BackLink = ({ appId }: { appId: string }) => (
  <a className="explore-back" href={`#${listPath(appId)}`}>
    {tr("← All cohorts", "← Todas las cohortes")}
  </a>
);

/** Member table of a membership page. */
const MembersTable = ({ appId, members }: { appId: string; members: CohortMembership["members"] }) => (
  <DataTable
    rows={members}
    columns={[
      {
        key: "u",
        label: tr("User", "Usuario"),
        render: (m) => (
          <a className="go" href={`#${userPath(appId, m.userKey)}`}>
            <code>{m.userKey}</code>
          </a>
        ),
      },
      { key: "l", label: tr("Last seen", "Última vez"), num: true, render: (m) => ago(m.lastSeen) },
      { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (m) => int(m.sessions) },
      { key: "f", label: tr("First seen", "Primera vez"), num: true, render: (m) => ago(m.firstSeen) },
    ]}
  />
);

const shareOf = (m: CohortMembership) => pct(m.population ? m.size / m.population : null);
const sizeText = (m: CohortMembership) =>
  tr(
    `${int(m.size)} of ${int(m.population)} active users (${shareOf(m)})`,
    `${int(m.size)} de ${int(m.population)} usuarios activos (${shareOf(m)})`,
  );
const isMembership = (x: unknown): x is CohortMembership => typeof (x as CohortMembership | null)?.size === "number";

// ───────── Editor ─────────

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

// ───────── One cohort ─────────

const CohortDetail = ({ appId, cohort }: { appId: string; cohort: Cohort }) => {
  const canWrite = useAccess().can("write");
  const [pages, setPages] = useState<CohortMembership[]>([]);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteTitle = useId();
  const first = useApi<CohortMembership>(`${base(appId)}/${encodeURIComponent(cohort.id)}/members?limit=50`);
  const all = first.data ? [first.data, ...pages] : [];
  const last = all.at(-1);

  const loadMore = async () => {
    if (!last?.nextCursor || more.busy) return;
    setMore({ busy: true, error: null });
    try {
      const next = await api<CohortMembership>(
        `${base(appId)}/${encodeURIComponent(cohort.id)}/members?limit=50&cursor=${encodeURIComponent(last.nextCursor)}`,
      );
      setPages((p) => [...p, next]);
      setMore({ busy: false, error: null });
    } catch (err) {
      setMore({ busy: false, error: errorText(err) });
    }
  };

  const remove = async () => {
    setMore((m) => ({ ...m, busy: true }));
    try {
      await api(`${base(appId)}/${encodeURIComponent(cohort.id)}`, { method: "DELETE" });
      go(`/apps/${appId}/users`);
    } catch (err) {
      setDeleteError(errorText(err));
      setMore((m) => ({ ...m, busy: false }));
    }
  };

  return (
    <div className="stack">
      <div className="explore-intro">
        <BackLink appId={appId} />
        <div className="explore-head">
          <h2 className="explore-title">{cohort.name}</h2>
          {canWrite && (
            <span className="explore-actions">
              <button type="button" onClick={() => go(`${cohortPath(appId, cohort.id)}/edit`)}>
                {tr("Edit", "Editar")}
              </button>
              <button type="button" className="quiet explore-danger" onClick={() => setDeleting(true)}>
                {tr("Delete", "Borrar")}
              </button>
            </span>
          )}
        </div>
        {cohort.description && <p className="explore-lead">{cohort.description}</p>}
      </div>
      <Section
        className={first.loading && first.data ? "loading" : undefined}
        title={tr("Members", "Miembros")}
        note={
          first.data &&
          tr(
            `Counted ${date(first.data.computedAt)}, and again every time you open this page`,
            `Contados el ${date(first.data.computedAt)}, y otra vez cada vez que abres esta página`,
          )
        }
      >
        {first.error && (
          <div className="error-box" role="alert">
            {first.error}{" "}
            <button type="button" onClick={first.reload}>
              {tr("Retry", "Reintentar")}
            </button>
          </div>
        )}
        {!first.data && !first.error && <Loading rows={8} />}
        {first.data && (
          <Readings
            lead
            items={[
              {
                label: tr("Users now", "Usuarios ahora"),
                value: int(first.data.size),
                note: tr(
                  `${shareOf(first.data)} of ${int(first.data.population)} active users`,
                  `${shareOf(first.data)} de ${int(first.data.population)} usuarios activos`,
                ),
              },
            ]}
          />
        )}
        <div className="cohort-definition">
          <p className="sub">{describeDefinition(cohort.definition)}</p>
          <ul>
            {cohort.definition.conditions.map((c, i) => (
              <li key={i}>{describeCondition(c)}</li>
            ))}
          </ul>
        </div>
        {first.data &&
          (first.data.members.length > 0 ? (
            <MembersTable appId={appId} members={all.flatMap((p) => p.members)} />
          ) : (
            <p className="empty">{tr("Nobody matches right now.", "Ahora mismo nadie las cumple.")}</p>
          ))}
        {more.error && (
          <div className="error-box" role="alert">
            {more.error}
          </div>
        )}
        {last?.nextCursor && (
          <button type="button" className="feed-more" aria-disabled={more.busy} onClick={() => void loadMore()}>
            {more.busy ? tr("Loading…", "Cargando…") : tr("Load more", "Cargar más")}
          </button>
        )}
      </Section>
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!more.busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${cohort.name}"?`, `¿Borrar «${cohort.name}»?`)}</h2>
          <p>
            {tr(
              "Only the cohort definition is deleted. Users and their data stay as they are.",
              "Solo se borra la definición de la cohorte. Los usuarios y sus datos no cambian.",
            )}
          </p>
          {deleteError && (
            <div className="error-box" role="alert">
              {deleteError}
            </div>
          )}
          <div className="row">
            <button type="button" className="danger" disabled={more.busy} onClick={() => void remove()}>
              {more.busy ? tr("Deleting…", "Borrando…") : tr("Delete cohort", "Borrar cohorte")}
            </button>
            <button type="button" data-autofocus disabled={more.busy} onClick={() => setDeleting(false)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

/** #/apps/:appId/users/cohorts/:cohortId[/edit], or /new to create one. */
export const CohortPage = ({ appId, cohortId, editing }: { appId: string; cohortId: string; editing: boolean }) => {
  const canWrite = useAccess().can("write");
  const isNew = cohortId === "new";
  const { data, error, reload } = useApi<Cohort>(isNew ? null : `${base(appId)}/${encodeURIComponent(cohortId)}`);
  if ((isNew || editing) && !canWrite)
    return (
      <div className="stack">
        <BackLink appId={appId} />
        <div className="notice">
          {tr(
            "Only people who can edit can create or change cohorts.",
            "Solo quien puede editar puede crear o cambiar cohortes.",
          )}
        </div>
      </div>
    );
  if (isNew) return <CohortEditor appId={appId} cohort={null} />;
  if (error)
    return (
      <div className="stack">
        <BackLink appId={appId} />
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      </div>
    );
  if (!data || data.id !== cohortId) return <Loading rows={8} />;
  return editing ? (
    <CohortEditor key={data.id} appId={appId} cohort={data} />
  ) : (
    <CohortDetail key={data.id} appId={appId} cohort={data} />
  );
};

// ───────── List (Users section) ─────────

const ListError = ({ children, retry }: { children: string; retry: () => void }) => (
  <div className="error-box" role="alert">
    {children}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

const NoCohorts = () => (
  <div className="empty">
    <p>{tr("No cohorts yet.", "Todavía no hay cohortes.")}</p>
    <p>
      {tr(
        "A cohort is a saved group of users, such as those who bought three times this month. Pulso works out who is in it every time you open it.",
        "Una cohorte es un grupo de usuarios guardado, como quienes compraron tres veces este mes. Pulso calcula quién está en ella cada vez que la abres.",
      )}
    </p>
  </div>
);

/** The saved cohorts beside the people, to jump to one. */
export const CohortLinks = ({ appId }: { appId: string }) => {
  const { data, error, reload } = useApi<Cohort[]>(base(appId));
  return (
    <Section
      title={tr("Cohorts", "Cohortes")}
      note={tr("Saved groups of users", "Grupos de usuarios guardados")}
      tools={data && data.length > 0 && <a href={`#${listPath(appId)}`}>{tr("See all", "Ver todas")}</a>}
    >
      {error && <ListError retry={reload}>{error}</ListError>}
      {!data && !error && <Loading rows={3} />}
      {data?.length === 0 && <NoCohorts />}
      {data && data.length > 0 && (
        <ul className="cohort-links">
          {data.slice(0, 8).map((c) => (
            <li key={c.id}>
              <a className="go" href={`#${cohortPath(appId, c.id)}`}>
                {c.name}
              </a>
              <p className="explore-detail">{c.description || summaryOf(c.definition)}</p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
};

export const CohortList = ({ appId }: { appId: string }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<Cohort[]>(base(appId));
  return (
    <>
      {canWrite && (
        <PageAction>
          <button type="button" className="primary" onClick={() => go(`${listPath(appId)}/new`)}>
            {tr("New cohort", "Nueva cohorte")}
          </button>
        </PageAction>
      )}
      <Section
        className="cohort-list"
        title={tr("Saved cohorts", "Cohortes guardadas")}
        note={tr(
          "Members are worked out again every time you open one",
          "Los miembros se calculan otra vez cada vez que abres una",
        )}
      >
        {error && <ListError retry={reload}>{error}</ListError>}
        {!data && !error && <Loading rows={5} />}
        {data?.length === 0 && <NoCohorts />}
        {data && data.length > 0 && (
          <DataTable
            rows={data}
            limit={10}
            columns={[
              {
                key: "n",
                label: tr("Cohort", "Cohorte"),
                render: (c) => (
                  <>
                    <a className="go" href={`#${cohortPath(appId, c.id)}`}>
                      {c.name}
                    </a>
                    {c.description && <span className="explore-detail">{c.description}</span>}
                  </>
                ),
              },
              { key: "d", label: tr("Who is in it", "Quién está en ella"), render: (c) => summaryOf(c.definition) },
              {
                key: "a",
                label: tr("Active in", "Activos en"),
                num: true,
                render: (c) => tr(`${c.definition.activeDays} days`, `${c.definition.activeDays} días`),
              },
              { key: "u", label: tr("Updated", "Actualizada"), num: true, render: (c) => ago(c.updatedAt) },
            ]}
          />
        )}
      </Section>
    </>
  );
};
