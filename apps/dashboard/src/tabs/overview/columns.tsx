// The tables and files of the Overview.
import type { Breakdown, Overview } from "../../api.ts";
import type { Column } from "../../charts.tsx";
import { ratioHeader } from "../../CsvButton.tsx";
import { int, pct } from "../../format.ts";
import { LevelIcon } from "../../level.tsx";
import { tr } from "../../locale.ts";

export type Day = Overview["daily"][number];
export type Named = Overview["topEvents"][number];

/** Same thresholds as <Health>, but it says the limit: a version nobody updates from is not worth the word "critical". */
export const CrashFree = ({ value }: { value: number | null | undefined }) =>
  typeof value === "number" && value < 0.98 ? (
    <span className="status act">
      <LevelIcon level="act" size={12} />
      {tr(`${pct(value)}, below 98%`, `${pct(value)}, menos del 98 %`)}
    </span>
  ) : (
    pct(value)
  );

export const breakdownColumns = (
  label: string,
  stability: boolean,
  name: (value: string) => string = (v) => v,
): Column<Breakdown>[] => [
  { key: "v", label, render: (r) => <strong>{name(r.value)}</strong>, value: (r) => r.value },
  { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
  { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (r) => int(r.sessions), value: (r) => r.sessions },
  ...(stability
    ? [
        {
          key: "cf",
          label: tr("Crash-free sessions", "Sesiones sin fallos"),
          num: true,
          csvLabel: ratioHeader(tr("Crash-free sessions", "Sesiones sin fallos")),
          value: (r: Breakdown) => r.crash_free,
          render: (r: Breakdown) => <CrashFree value={r.crash_free} />,
        },
      ]
    : []),
];

export const namedColumns = (label: string): Column<Named>[] => [
  { key: "n", label, render: (r) => r.name, value: (r) => r.name },
  { key: "c", label: tr("Count", "Veces"), render: (r) => int(r.count), value: (r) => r.count },
  { key: "u", label: tr("Users", "Usuarios"), render: (r) => int(r.users), value: (r) => r.users },
];

export const dayColumn: Column<Day> = { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day };
export const dayCount = (key: keyof Day, label: string): Column<Day> => ({
  key,
  label,
  num: true,
  render: (r) => int(Number(r[key])),
  value: (r) => r[key],
});
