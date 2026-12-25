// A table that scrolls and loads its rows in pages.
import { tr } from "../locale.ts";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { CsvField, CsvValue } from "../csv.ts";

export interface Column<T> {
  key: string;
  label: string;
  num?: boolean;
  render: (row: T) => ReactNode;
  /** Raw value for the CSV download. A column without one (and without `extra`) is not exported. */
  value?: (row: T) => CsvValue;
  /** CSV header when it differs from `label`, such as one that names the unit. */
  csvLabel?: string;
  /** More CSV columns after this one, such as the bounds of the interval it shows. */
  extra?: CsvField<T>[];
}

/** Only add a Tab stop when the table needs horizontal scrolling. */
export function TableViewport({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  useLayoutEffect(() => {
    const viewport = ref.current;
    if (!viewport) return;
    const measure = () => setScrollable(viewport.scrollWidth > viewport.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="table-wrap" ref={ref} tabIndex={scrollable ? 0 : undefined}>
      {children}
    </div>
  );
}

const PAGE = 40;

/**
 * A table of records. At 900 px and below each row becomes an entry of a list: the first column is its title and the
 * others show their label beside the value, so nothing is cut off or scrolls sideways. For matrices, where columns are
 * compared with each other, write a `<table>` inside `TableViewport` instead.
 */
export function DataTable<T>({
  rows,
  columns,
  onRowClick,
  limit,
}: {
  rows: T[];
  columns: Column<T>[];
  onRowClick?: (row: T) => void;
  /** Shows this many rows at first, with a button for the next 40. */
  limit?: number;
}) {
  const [extra, setExtra] = useState(0);
  if (rows.length === 0) return <div className="empty">{tr("No data for this period", "Sin datos en este periodo")}</div>;
  const shown = limit === undefined ? rows : rows.slice(0, limit + extra);
  const more = Math.min(PAGE, rows.length - shown.length);
  return (
    <>
      <TableViewport>
        {/* The list layout changes `display`, and browsers then forget what a table is unless the roles are written. */}
        <table className="stack" role="table">
          <thead role="rowgroup">
            <tr role="row">
              {columns.map((c) => (
                <th key={c.key} className={c.num ? "num" : undefined} role="columnheader" scope="col">
                  {c.label || <span className="visually-hidden">{tr("Actions", "Acciones")}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {shown.map((row, i) => (
              <tr
                key={i}
                role="row"
                className={onRowClick ? "clickable" : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onKeyDown={onRowClick ? (e) => e.key === "Enter" && onRowClick(row) : undefined}
              >
                {columns.map((c, at) => (
                  <td
                    key={c.key}
                    className={c.num ? "num" : undefined}
                    role="cell"
                    data-label={at > 0 && c.label ? c.label : undefined}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableViewport>
      {more > 0 && (
        <button type="button" className="more" onClick={() => setExtra(extra + PAGE)}>
          {tr(`Show ${more} more`, `Ver ${more} más`)}
        </button>
      )}
    </>
  );
}
