import { useId, useState } from "react";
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
import { go, useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { useAccess } from "../session.tsx";

// Saved dynamic cohorts, shown inside the Users section: a list under the user search, and one page per
// cohort at #/apps/:appId/users/cohorts/:cohortId (or /new). Members are computed by the server on read.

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

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const base = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/cohorts`;
const cohortPath = (appId: string, id: string) => `/apps/${appId}/users/cohorts/${encodeURIComponent(id)}`;

/** Size and member table of a membership page. */
const MembersTable = ({ appId, members }: { appId: string; members: CohortMembership["members"] }) => (
  <DataTable
    rows={members}
    onRowClick={(m) => go(`/apps/${appId}/users/${encodeURIComponent(m.userKey)}`)}
    columns={[
      { key: "u", label: tr("User", "Usuario"), render: (m) => <code>{m.userKey}</code> },
      { key: "f", label: tr("First seen", "Primera vez"), render: (m) => date(m.firstSeen) },
      { key: "l", label: tr("Last seen", "Última vez"), render: (m) => ago(m.lastSeen) },
      { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (m) => int(m.sessions) },
    ]}
  />
);

const sizeText = (m: CohortMembership) =>
  tr(
    `${int(m.size)} of ${int(m.population)} active users (${pct(m.population ? m.size / m.population : null)})`,
    `${int(m.size)} de ${int(m.population)} usuarios activos (${pct(m.population ? m.size / m.population : null)})`,
  );

// ───────── Editor ─────────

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
  const set = (next: Partial<DraftCondition>) => onChange({ ...c, ...next });
  const label = `${tr("Condition", "Condición")} ${index + 1}`;
  const daysField = (
    <label className="field">
      <span>{tr("Days", "Días")}</span>
      <input type="number" min={1} max={365} value={c.days} onChange={(e) => set({ days: e.target.value })} />
    </label>
  );
  return (
    <fieldset className="card stack" style={{ margin: 0 }}>
      <legend>{label}</legend>
      <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
        <label className="field">
          <span>{tr("Type", "Tipo")}</span>
          <select value={c.type} onChange={(e) => onChange(blankCondition(e.target.value as ConditionType))}>
            {(Object.keys(TYPE_LABEL) as ConditionType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        {c.type === "trait" && (
          <label className="field">
            <span>{tr("Trait", "Rasgo")}</span>
            <input value={c.key} maxLength={64} placeholder="plan" onChange={(e) => set({ key: e.target.value })} />
          </label>
        )}
        {c.type === "event" && (
          <label className="field">
            <span>{tr("Kind", "Clase")}</span>
            <select value={c.kind} onChange={(e) => set({ kind: e.target.value as "track" | "screen" })}>
              <option value="track">{tr("Event", "Evento")}</option>
              <option value="screen">{tr("Screen", "Pantalla")}</option>
            </select>
          </label>
        )}
        <label className="field">
          <span>{tr("Condition", "Condición")}</span>
          <select value={c.op} onChange={(e) => set({ op: e.target.value })}>
            {Object.entries(OPS[c.type]).map(([op, text]) => (
              <option key={op} value={op}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {c.type === "trait" && c.op !== "exists" && c.op !== "not_exists" && (
          <label className="field">
            <span>{tr("Value", "Valor")}</span>
            <input
              value={c.value}
              maxLength={200}
              inputMode={c.op === "gt" || c.op === "lt" ? "decimal" : undefined}
              onChange={(e) => set({ value: e.target.value })}
            />
          </label>
        )}
        {(c.type === "platform" || c.type === "app_version") && (
          <label className="field">
            <span>{tr("Value", "Valor")}</span>
            <input
              value={c.value}
              maxLength={40}
              placeholder={c.type === "platform" ? "ios" : "1.2.0"}
              onChange={(e) => set({ value: e.target.value })}
            />
          </label>
        )}
        {c.type === "event" && (
          <>
            <label className="field">
              <span>
                {c.kind === "screen" ? tr("Screen name", "Nombre de la pantalla") : tr("Event name", "Nombre del evento")}
              </span>
              <input value={c.name} maxLength={120} placeholder="purchase" onChange={(e) => set({ name: e.target.value })} />
            </label>
            <label className="field">
              <span>
                {c.op === "did" ? tr("At least (times)", "Al menos (veces)") : tr("Fewer than (times)", "Menos de (veces)")}
              </span>
              <input type="number" min={1} max={10000} value={c.count} onChange={(e) => set({ count: e.target.value })} />
            </label>
          </>
        )}
        {(c.type === "first_seen" || c.type === "revenue" || c.type === "event") && daysField}
        {removable && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={tr(`Remove ${label.toLowerCase()}`, `Quitar ${label.toLowerCase()}`)}
          >
            {tr("Remove", "Quitar")}
          </button>
        )}
      </div>
      {c.type === "event" && (
        <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
          <label className="field">
            <span>{tr("Where property (optional)", "Con la propiedad (opcional)")}</span>
            <input value={c.whereKey} maxLength={64} placeholder="plan" onChange={(e) => set({ whereKey: e.target.value })} />
          </label>
          <label className="field">
            <span>{tr("equals", "igual a")}</span>
            <input value={c.whereValue} maxLength={200} placeholder="pro" onChange={(e) => set({ whereValue: e.target.value })} />
          </label>
        </div>
      )}
    </fieldset>
  );
};

const MAX_CONDITIONS = 10;

export const CohortEditor = ({ appId, cohort }: { appId: string; cohort: Cohort | null }) => {
  const [draft, setDraft] = useState<Draft>(() => (cohort ? draftOf(cohort) : blankDraft()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<CohortMembership | null>(null);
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

  const run = async (action: (input: CohortInput) => Promise<void>) => {
    const checked = toInput(draft);
    if ("problem" in checked) return setError(checked.problem);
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
      className="card stack"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      <h2 id={titleId}>{cohort ? tr("Edit cohort", "Editar cohorte") : tr("New cohort", "Nueva cohorte")}</h2>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input value={draft.name} maxLength={80} required onChange={(e) => update({ name: e.target.value })} />
      </label>
      <label className="field">
        <span>{tr("Description (optional)", "Descripción (opcional)")}</span>
        <input value={draft.description} maxLength={500} onChange={(e) => update({ description: e.target.value })} />
      </label>
      <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
        <label className="field">
          <span>{tr("Active in the last (days)", "Activos en los últimos (días)")}</span>
          <input
            type="number"
            min={1}
            max={365}
            value={draft.activeDays}
            onChange={(e) => update({ activeDays: e.target.value })}
          />
        </label>
        <label className="field">
          <span>{tr("Match", "Cumplir")}</span>
          <select value={draft.match} onChange={(e) => update({ match: e.target.value as "all" | "any" })}>
            <option value="all">{tr("All conditions", "Todas las condiciones")}</option>
            <option value="any">{tr("Any condition", "Alguna condición")}</option>
          </select>
        </label>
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
        <div className="row">
          <button type="button" onClick={() => update({ conditions: [...draft.conditions, blankCondition()] })}>
            {tr("Add condition", "Añadir condición")}
          </button>
        </div>
      )}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {preview && (
        <section className="stack" aria-live="polite">
          <strong>{sizeText(preview)}</strong>
          <MembersTable appId={appId} members={preview.members} />
        </section>
      )}
      <div className="row">
        <button className="primary" aria-disabled={busy}>
          {busy
            ? tr("Saving…", "Guardando…")
            : cohort
              ? tr("Save cohort", "Guardar cohorte")
              : tr("Create cohort", "Crear cohorte")}
        </button>
        <button type="button" disabled={busy} onClick={() => void runPreview()}>
          {tr("Preview", "Vista previa")}
        </button>
        <button type="button" disabled={busy} onClick={() => go(cohort ? cohortPath(appId, cohort.id) : `/apps/${appId}/users`)}>
          {tr("Cancel", "Cancelar")}
        </button>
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
      <section className="card stack">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>{cohort.name}</h2>
          <a href={`#/apps/${appId}/users`}>{tr("All cohorts", "Todas las cohortes")}</a>
        </div>
        {cohort.description && <p style={{ margin: 0 }}>{cohort.description}</p>}
        <p className="muted small" style={{ margin: 0 }}>
          {describeDefinition(cohort.definition)}
        </p>
        <ul style={{ margin: 0 }}>
          {cohort.definition.conditions.map((c, i) => (
            <li key={i}>{describeCondition(c)}</li>
          ))}
        </ul>
        {canWrite && (
          <div className="row">
            <button type="button" onClick={() => go(`${cohortPath(appId, cohort.id)}/edit`)}>
              {tr("Edit", "Editar")}
            </button>
            <button type="button" className="danger" onClick={() => setDeleting(true)}>
              {tr("Delete", "Borrar")}
            </button>
          </div>
        )}
      </section>
      <section className={`card stack${first.loading ? " loading" : ""}`}>
        <div className="card-head">
          <h2>{tr("Members", "Miembros")}</h2>
          {first.data && <span className="sub">{sizeText(first.data)}</span>}
        </div>
        {first.error && <div className="error-box">{first.error}</div>}
        {first.data && (
          <>
            <MembersTable appId={appId} members={all.flatMap((p) => p.members)} />
            <p className="muted small" style={{ margin: 0 }}>
              {tr(
                `Computed ${date(first.data.computedAt)} from current data; membership updates as users act.`,
                `Calculado el ${date(first.data.computedAt)} con los datos actuales; los miembros cambian según actúan los usuarios.`,
              )}
            </p>
          </>
        )}
        {more.error && (
          <div className="error-box" role="alert">
            {more.error}
          </div>
        )}
        {last?.nextCursor && (
          <div className="row">
            <button type="button" aria-disabled={more.busy} onClick={() => void loadMore()}>
              {more.busy ? tr("Loading…", "Cargando…") : tr("Load more", "Cargar más")}
            </button>
          </div>
        )}
      </section>
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!more.busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${cohort.name}"?`, `¿Borrar «${cohort.name}»?`)}</h2>
          <p style={{ margin: 0 }}>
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
  const { data, error } = useApi<Cohort>(isNew ? null : `${base(appId)}/${encodeURIComponent(cohortId)}`);
  if (isNew || editing) {
    if (!canWrite)
      return (
        <div className="notice">
          {tr(
            "Only people who can edit can create or change cohorts.",
            "Solo quien puede editar puede crear o cambiar cohortes.",
          )}
        </div>
      );
    if (isNew) return <CohortEditor appId={appId} cohort={null} />;
  }
  if (error) return <div className="error-box">{error}</div>;
  if (!data || data.id !== cohortId) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  return editing ? (
    <CohortEditor key={data.id} appId={appId} cohort={data} />
  ) : (
    <CohortDetail key={data.id} appId={appId} cohort={data} />
  );
};

// ───────── List (Users section) ─────────

export const CohortList = ({ appId }: { appId: string }) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<Cohort[]>(base(appId));
  const titleId = useId();
  return (
    <section className="card stack" aria-labelledby={titleId}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 id={titleId}>{tr("Cohorts", "Cohortes")}</h2>
        {canWrite && (
          <button type="button" className="primary" onClick={() => go(`/apps/${appId}/users/cohorts/new`)}>
            {tr("New cohort", "Nueva cohorte")}
          </button>
        )}
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {tr(
          "Saved segments of users by traits, platform, version and behavior. Members are recalculated every time you open one.",
          "Segmentos guardados de usuarios por rasgos, plataforma, versión y comportamiento. Los miembros se recalculan cada vez que abres uno.",
        )}
      </p>
      {error && (
        <div className="error-box" role="alert">
          {error} <button onClick={reload}>{tr("Retry", "Reintentar")}</button>
        </div>
      )}
      {data && data.length === 0 && <div className="empty">{tr("No cohorts yet.", "Todavía no hay cohortes.")}</div>}
      {data && data.length > 0 && (
        <ul className="stack" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
          {data.map((c) => (
            <li key={c.id}>
              <a href={`#${cohortPath(appId, c.id)}`}>
                <strong>{c.name}</strong>
              </a>
              <div className="muted small">
                {c.description ||
                  c.definition.conditions.map(describeCondition).join(c.definition.match === "all" ? " · " : tr(" or ", " o "))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
