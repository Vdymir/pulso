import "../styles/explore.css";
import { type EventDetail, type FilterOp, type PropertyFilter } from "../api.ts";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";

export const filterOps = (): { op: FilterOp; label: string }[] => [
  { op: "eq", label: tr("is", "es") },
  { op: "neq", label: tr("is not", "no es") },
  { op: "contains", label: tr("contains", "contiene") },
  { op: "gt", label: tr("is greater than", "es mayor que") },
  { op: "lt", label: tr("is less than", "es menor que") },
  { op: "exists", label: tr("is set", "existe") },
  { op: "not_exists", label: tr("is not set", "no existe") },
];
const needsValue = (op: FilterOp) => op !== "exists" && op !== "not_exists";
export const filterReady = (f: PropertyFilter) => f.property.trim() !== "" && (!needsValue(f.op) || (f.value ?? "") !== "");
/** The filter as the API expects it. */
export const filterBody = (f: PropertyFilter) =>
  needsValue(f.op) ? { property: f.property.trim(), op: f.op, value: f.value ?? "" } : { property: f.property.trim(), op: f.op };

/** The end of a sentence about one event: "where plan is pro and price is greater than 5". */
export const FilterEditor = ({
  appId,
  event,
  filters,
  onChange,
  label,
}: {
  appId: string;
  event: string;
  filters: PropertyFilter[];
  onChange: (filters: PropertyFilter[]) => void;
  label: string;
}) => {
  const detail = useApi<EventDetail>(
    event && filters.length > 0 ? `/api/apps/${appId}/events/${encodeURIComponent(event)}?days=90` : null,
  );
  const listId = `props-${label.replace(/\W+/g, "-")}`;
  const set = (i: number, patch: Partial<PropertyFilter>) => onChange(filters.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  return (
    <div className="explore-where">
      <datalist id={listId}>
        {(detail.data?.props ?? []).map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      {filters.map((f, i) => (
        <div className="explore-sentence" key={i}>
          <span>{i === 0 ? tr("where", "donde") : tr("and", "y")}</span>
          <input
            list={listId}
            value={f.property}
            placeholder={tr("property", "propiedad")}
            aria-label={`${label} · ${tr("property", "propiedad")} ${i + 1}`}
            onChange={(e) => set(i, { property: e.target.value })}
            maxLength={120}
          />
          <select
            value={f.op}
            aria-label={`${label} · ${tr("operator", "operador")} ${i + 1}`}
            onChange={(e) => set(i, { op: e.target.value as FilterOp })}
          >
            {filterOps().map((o) => (
              <option key={o.op} value={o.op}>
                {o.label}
              </option>
            ))}
          </select>
          {needsValue(f.op) && (
            <input
              value={f.value ?? ""}
              placeholder={tr("value", "valor")}
              aria-label={`${label} · ${tr("value", "valor")} ${i + 1}`}
              onChange={(e) => set(i, { value: e.target.value })}
              maxLength={200}
            />
          )}
          <button
            type="button"
            className="quiet"
            onClick={() => onChange(filters.filter((_, j) => j !== i))}
            aria-label={`${label} · ${tr("Remove filter", "Quitar filtro")} ${i + 1}`}
          >
            {tr("Remove", "Quitar")}
          </button>
        </div>
      ))}
      {filters.length < 5 && (
        <button
          type="button"
          className="link-button"
          disabled={!event}
          onClick={() => onChange([...filters, { property: "", op: "eq", value: "" }])}
        >
          {tr("+ Filter by property", "+ Filtrar por propiedad")}
        </button>
      )}
    </div>
  );
};
