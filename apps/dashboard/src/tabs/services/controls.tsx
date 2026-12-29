// What the pages of the traces and of the logs of the backends have in common.
import { date } from "../../format.ts";
import { tr } from "../../locale.ts";

export const Failed = ({ error, retry }: { error: string; retry: () => void }) => (
  <div className="error-box" role="alert">
    {error}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

/** Whole days, but for the last hour. */
const periodText = (hours: number) =>
  hours === 1
    ? tr("Last hour", "Última hora")
    : hours === 24
      ? tr("Last 24 hours", "Últimas 24 horas")
      : tr(`Last ${hours / 24} days`, `Últimos ${hours / 24} días`);

export const Choice = ({
  label,
  all,
  value,
  options,
  onChange,
}: {
  label: string;
  all: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) => (
  <label className="field">
    <span>{label}</span>
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{all}</option>
      {/* A link may name one that has sent nothing. */}
      {[...new Set([...options, ...(value ? [value] : [])])].sort().map((option) => (
        <option key={option}>{option}</option>
      ))}
    </select>
  </label>
);

/** The last hours, or the fixed times that a link came with. */
export const When = ({
  filters: { from, to, hours: chosen },
  hours,
  onChange,
}: {
  filters: { from: number | null; to: number | null; hours: number };
  hours: readonly number[];
  onChange: (change: { hours: number; from: null; to: null }) => void;
}) => {
  const fixed = from !== null || to !== null;
  return (
    <label className="field">
      <span>{tr("When", "Cuándo")}</span>
      <select
        value={fixed ? "fixed" : String(chosen)}
        onChange={(e) => onChange({ hours: Number(e.target.value), from: null, to: null })}
      >
        {fixed && (
          <option value="fixed">
            {tr(
              `From ${from === null ? "the start" : date(from)} to ${to === null ? "now" : date(to)}`,
              `De ${from === null ? "el principio" : date(from)} a ${to === null ? "ahora" : date(to)}`,
            )}
          </option>
        )}
        {hours.map((h) => (
          <option key={h} value={h}>
            {periodText(h)}
          </option>
        ))}
      </select>
    </label>
  );
};
