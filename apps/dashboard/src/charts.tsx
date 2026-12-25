import { decimal, tr } from "./locale.ts";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import type { DayRange } from "./csv.ts";
import { CsvButton } from "./CsvButton.tsx";
import { LevelIcon } from "./level.tsx";
import { Section } from "./section.tsx";
import { type Column, DataTable } from "./charts/DataTable.tsx";

export { useWidth, isPartialDay, keyHint, stepDay, type Series } from "./charts/plot.tsx";
export { type Column, TableViewport, DataTable } from "./charts/DataTable.tsx";
export { LineChart } from "./charts/LineChart.tsx";
export { ColumnChart } from "./charts/ColumnChart.tsx";

/** Color slots in a fixed order: app N always has the same color. */
export const slot = (i: number) => `var(--s${(i % 8) + 1})`;

/** A `Section` whose content can be swapped for its table, with the CSV download of that table. */
export function ChartCard<T>({
  title,
  subtitle,
  table,
  csv,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  table?: { rows: T[]; columns: Column<T>[] };
  /** Offers `table` as a CSV download under this report name. */
  csv?: { report: string; range?: DayRange; disabled?: boolean };
  /** More controls for the card header. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Section
      title={title}
      note={subtitle}
      table={table && <DataTable rows={table.rows} columns={table.columns} />}
      tools={
        ((table && csv) || actions) && (
          <>
            {table && csv && <CsvButton {...csv} title={title} columns={table.columns} rows={table.rows} />}
            {actions}
          </>
        )
      }
    >
      {children}
    </Section>
  );
}

// ───────── Legend ─────────

export const Legend = ({ items, kind = "line" }: { items: { label: string; color: string }[]; kind?: "line" | "rect" }) =>
  items.length < 2 ? null : (
    <div className="legend">
      {items.map((it) => (
        <span key={it.label}>
          {kind === "line" ? (
            <i className="line-key" style={{ background: it.color }} />
          ) : (
            <i className="swatch" style={{ background: it.color }} />
          )}
          {it.label}
        </span>
      ))}
    </div>
  );

// ───────── Sorted horizontal bars ─────────

/** A ranking: name and value, with a thin bar under both. The value is always visible, so there is nothing to hover. */
export function BarList<T>({
  rows,
  label,
  value,
  format,
  detail,
  href,
  onClick,
  max,
  mono = false,
  hideZeroBars = false,
}: {
  rows: T[];
  label: (row: T) => string;
  value: (row: T) => number;
  format: (v: number) => string;
  /** More about a row, in secondary text after its value. */
  detail?: (row: T) => string;
  /** Makes each name a link. */
  href?: (row: T) => string;
  onClick?: (row: T) => void;
  max?: number;
  /** For names that are code, such as events. */
  mono?: boolean;
  /** Draws no bar for a zero value instead of the thin stub that keeps tiny values visible. */
  hideZeroBars?: boolean;
}) {
  if (rows.length === 0) return <div className="empty">{tr("No data for this period", "Sin datos en este periodo")}</div>;
  const top = max ?? Math.max(...rows.map((r) => Math.abs(value(r))), 1);
  return (
    <div className="bars">
      {rows.map((row, i) => {
        const v = value(row);
        const name = mono ? <code>{label(row)}</code> : label(row);
        return (
          <div
            key={i}
            className="bar-row"
            {...(onClick && {
              tabIndex: 0,
              role: "button",
              onClick: () => onClick(row),
              onKeyDown: (e: React.KeyboardEvent) => e.key === "Enter" && onClick(row),
            })}
          >
            <span className="name">{href ? <a href={href(row)}>{name}</a> : name}</span>
            <span className="bar-value">
              {format(v)}
              {detail && <span className="muted"> {detail(row)}</span>}
            </span>
            <span className="bar-track">
              {!(hideZeroBars && v === 0) && (
                <span className={`bar${v < 0 ? " neg" : ""}`} style={{ width: `${Math.max((Math.abs(v) / top) * 100, 0.5)}%` }} />
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ───────── Figures ─────────

export const Tile = ({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) => (
  <div className="tile">
    <div className="label">{label}</div>
    <div className="value">{value}</div>
    {hint && <div className="hint">{hint}</div>}
  </div>
);

export const Hero = ({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) => (
  <div className="hero">
    <div className="label">{label}</div>
    <div className="value">{value}</div>
    {hint && <div className="muted">{hint}</div>}
  </div>
);

/**
 * A crash-free rate and what it means, never by color alone. A healthy one is plain ink: color and an icon mean
 * "look here". `scope` says what it covers when that is not the whole period, such as "on 3.2.1".
 */
export const Health = ({ value, scope }: { value: number | null | undefined; scope?: string }) => {
  if (value === null || value === undefined) return <span className="muted">—</span>;
  const [level, text] =
    value >= 0.995
      ? ([null, tr("Healthy", "Saludable")] as const)
      : value >= 0.98
        ? (["watch", tr("Needs attention", "Atención")] as const)
        : (["act", tr("Critical", "Crítico")] as const);
  return (
    <span className={`status${level ? ` ${level}` : ""}`}>
      {level && <LevelIcon level={level} size={12} />}
      {decimal(value * 100, 1)}
      {tr("%", " %")} {scope && <span className="muted small">{scope}</span>}
      <span className="muted small">{text}</span>
    </span>
  );
};

/** The colors of a heatmap cell, from "almost none" (0) to the maximum (1). Its text stays `--ink`. */
export const rampCell = (ratio: number): CSSProperties =>
  ({ "--heat": Math.min(1, Math.max(0, ratio)), background: "var(--heat-fill)" }) as CSSProperties;

export const useCopy = () => {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return {
    copied,
    copy: (text: string) => {
      void navigator.clipboard?.writeText(text);
      setCopied(text);
    },
  };
};

export const CopyField = ({ value, label }: { value: string; label?: string }) => {
  const { copied, copy } = useCopy();
  return (
    <div className="stack" style={{ gap: 4 }}>
      {label && <span className="muted small">{label}</span>}
      <div className="copy">
        <code>{value}</code>
        <button type="button" onClick={() => copy(value)}>
          {copied === value ? tr("Copied", "Copiado") : tr("Copy", "Copiar")}
        </button>
      </div>
    </div>
  );
};
