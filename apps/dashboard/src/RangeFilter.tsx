export const RangeFilter = ({ days, onChange }: { days: number; onChange: (d: number) => void }) => (
  <div className="seg" role="group" aria-label="Rango de fechas">
    {[7, 30, 90].map((d) => (
      <button key={d} type="button" className={days === d ? "on" : undefined} aria-pressed={days === d} onClick={() => onChange(d)}>
        {days === d ? "✓ " : ""}
        {d} días
      </button>
    ))}
  </div>
);
