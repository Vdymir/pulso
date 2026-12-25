// The editable conditions of a cohort, their checks and how they read as text.
import type { CohortCondition, CohortDefinition, CohortInput } from "../../api.ts";
import { tr } from "../../locale.ts";

export type ConditionType = CohortCondition["type"];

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

export const TYPE_LABEL: Record<ConditionType, string> = {
  trait: tr("User trait", "Rasgo del usuario"),
  platform: tr("Platform", "Plataforma"),
  app_version: tr("App version", "Versión de la app"),
  first_seen: tr("First seen", "Primera vez"),
  event: tr("Event", "Evento"),
  revenue: tr("Purchase", "Compra"),
};

export const OPS: Record<ConditionType, Record<string, string>> = {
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

export const blankCondition = (type: ConditionType = "event"): DraftCondition => ({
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
export const wholeDays = (raw: string) => {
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
export const summaryOf = (d: CohortDefinition) =>
  d.conditions.map(describeCondition).join(d.match === "all" ? " · " : tr(" or ", " o "));
