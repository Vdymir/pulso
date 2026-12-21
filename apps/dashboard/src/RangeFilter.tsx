import { tr } from "./locale.ts";

/** The three date ranges. Keep the choice with `useDays`, so every screen shares it. */
export const RangeFilter = ({ days, onChange }: { days: number; onChange: (d: number) => void }) => (
  <div className="seg" role="group" aria-label={tr("Date range", "Rango de fechas")}>
    {[7, 30, 90].map((d) => (
      <button key={d} type="button" aria-pressed={days === d} onClick={() => onChange(d)}>
        {d} {tr("days", "días")}
      </button>
    ))}
  </div>
);
