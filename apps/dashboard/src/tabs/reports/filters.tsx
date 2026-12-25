// Period and filter controls of a report.
import type { ReportRange } from "../../api.ts";
import { tr } from "../../locale.ts";
import { RANGE_DAYS } from "./model.ts";

export const RangeControl = ({ range, onChange }: { range: ReportRange; onChange: (r: ReportRange) => void }) => {
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      <label className="field">
        <span>{tr("Date range", "Rango de fechas")}</span>
        <select
          value={range.type === "relative" ? String(range.days) : "custom"}
          onChange={(e) =>
            onChange(
              e.target.value === "custom"
                ? {
                    type: "absolute",
                    from: new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10),
                    to: today,
                  }
                : { type: "relative", days: Number(e.target.value) },
            )
          }
        >
          {RANGE_DAYS.map((d) => (
            <option key={d} value={d}>
              {tr(`Last ${d} days`, `Últimos ${d} días`)}
            </option>
          ))}
          <option value="custom">{tr("Custom dates", "Fechas personalizadas")}</option>
        </select>
      </label>
      {range.type === "absolute" && (
        <>
          <label className="field">
            <span>{tr("From", "Desde")}</span>
            <input type="date" value={range.from} max={range.to} onChange={(e) => onChange({ ...range, from: e.target.value })} />
          </label>
          <label className="field">
            <span>{tr("To", "Hasta")}</span>
            <input type="date" value={range.to} min={range.from} onChange={(e) => onChange({ ...range, to: e.target.value })} />
          </label>
        </>
      )}
    </>
  );
};

export const FilterChoices = ({
  legend,
  options,
  selected,
  max,
  name = (value) => value,
  onChange,
}: {
  legend: string;
  options: string[];
  selected: string[];
  max: number;
  name?: (value: string) => string;
  onChange: (values: string[]) => void;
}) => {
  const all = [...new Set([...selected, ...options])];
  return (
    <fieldset className="choices">
      <legend>{legend}</legend>
      {all.length === 0 ? (
        <span className="muted small">{tr("No values seen in the last 90 days.", "Sin valores en los últimos 90 días.")}</span>
      ) : (
        all.map((value) => {
          const on = selected.includes(value);
          return (
            <label key={value} className="choice">
              <input
                type="checkbox"
                checked={on}
                disabled={!on && selected.length >= max}
                onChange={(e) => onChange(e.target.checked ? [...selected, value] : selected.filter((v) => v !== value))}
              />
              <span>{name(value)}</span>
            </label>
          );
        })
      )}
    </fieldset>
  );
};
