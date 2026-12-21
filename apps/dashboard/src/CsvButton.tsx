import { createContext, type ReactNode, useContext } from "react";
import type { Column } from "./charts.tsx";
import { type CsvField, type CsvValue, csvFileName, type DayRange, downloadFile, toCsv } from "./csv.ts";
import { tr } from "./locale.ts";
import { Menu, MenuChevron, MenuContext } from "./section.tsx";

/** Name of the app (or "portfolio") that goes into the file names of the reports below. */
export const CsvScope = createContext("app");

/** The exported fields of a table: each column that declares a raw `value`, followed by its extra ones. */
export const csvFields = <T,>(columns: Column<T>[]): CsvField<T>[] =>
  columns.flatMap((c) => [
    ...(c.value ? [{ label: c.csvLabel ?? c.label, value: c.value as (row: T) => CsvValue }] : []),
    ...(c.extra ?? []),
  ]);

/** Headers name the unit, because the cells hold plain numbers. */
export const ratioHeader = (label: string) => `${label} ${tr("(ratio 0–1)", "(proporción 0–1)")}`;
export const usdHeader = (label: string) => `${label} (USD)`;

export function CsvButton<T>({
  report,
  title,
  columns,
  rows,
  range,
  disabled = false,
}: {
  /** Part of the file name, such as "top-events". */
  report: string;
  /** What is downloaded, for the accessible name: a view may have several of these buttons. */
  title: string;
  columns: Column<T>[];
  rows: readonly T[];
  /** The days the data covers; without one the file is named after today. */
  range?: DayRange;
  /** While newer data is on its way, so a file never mixes old figures with new filters. */
  disabled?: boolean;
}) {
  const app = useContext(CsvScope);
  const inMenu = useContext(MenuContext);
  if (rows.length === 0) return null;
  const text = tr("Download CSV", "Descargar CSV");
  return (
    <button
      type="button"
      className="link-button"
      disabled={disabled}
      aria-label={`${text}: ${title}`}
      onClick={() => downloadFile(csvFileName(app, report, range), toCsv(csvFields(columns), rows))}
    >
      {inMenu ? title : text}
    </button>
  );
}

/**
 * One "Download CSV" button for a section with several files: put a `<CsvButton>` for each one inside, and it lists
 * them by title. The stylesheet hides it while none of them has rows.
 */
export const CsvMenu = ({ children }: { children: ReactNode }) => (
  <Menu
    className="csv-menu"
    button={
      <>
        {tr("Download CSV", "Descargar CSV")}
        <MenuChevron />
      </>
    }
  >
    {children}
  </Menu>
);
