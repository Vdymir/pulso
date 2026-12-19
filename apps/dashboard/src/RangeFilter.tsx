import { tr } from "./locale.ts";
export const RangeFilter = ({ days, onChange }: { days: number; onChange: (d: number) => void }) => (
  <div className="seg" role="group" aria-label={tr("Date range", "Rango de fechas")}>
    {[7, 30, 90].map((d) => (
      <button
        key={d}
        type="button"
        className={days === d ? "on" : undefined}
        aria-pressed={days === d}
        onClick={() => onChange(d)}
      >
        {days === d ? "✓ " : ""}
        {d} {tr("days", "días")}
      </button>
    ))}
  </div>
);
