import { tr, locale, decimal } from "./locale.ts";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CsvField, CsvValue, DayRange } from "./csv.ts";
import { CsvButton } from "./CsvButton.tsx";
import { shortDay } from "./format.ts";
import { LevelIcon } from "./level.tsx";
import { Section } from "./section.tsx";

/** Ranuras categóricas en orden fijo (nunca cíclico): la app N siempre tiene el mismo color. */
export const slot = (i: number) => `var(--s${(i % 8) + 1})`;

/** The width of an element, kept up to date. Put the ref on an element that fills the space of the chart. */
export const useWidth = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
};

/** Ticks "limpios" para el eje Y. */
const niceTicks = (min: number, max: number, count = 4) => {
  if (max === min) max = min + 1;
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
};

const tickLabel = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${decimal(v / 1_000_000, a >= 10_000_000 ? 0 : 1)}M`;
  if (a >= 10_000) return `${Math.round(v / 1000)}K`;
  return new Intl.NumberFormat(locale).format(v);
};

/** El servidor agrupa por día UTC: el día de hoy aún está en curso y no es comparable. */
export const isPartialDay = (day: string) => day === new Date().toISOString().slice(0, 10);
const dayTitle = (day: string) =>
  isPartialDay(day) ? `${shortDay(day)}${tr(" · today, in progress", " · hoy, en curso")}` : shortDay(day);

/** Hidden from sight, still read by screen readers. Inline so charts need no extra stylesheet rule. */
const srOnly: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};

export const keyHint = () =>
  tr("Use the left and right arrow keys to read each day.", "Usa las flechas izquierda y derecha para leer cada día.");

/**
 * Arrow-key navigation over the days of a chart, which is a single Tab stop. Returns the next index,
 * `null` to clear the selection, or `undefined` when the key is not handled.
 */
export const stepDay = (key: string, current: number | null, count: number): number | null | undefined => {
  if (count === 0) return undefined;
  if (key === "ArrowRight") return current === null ? 0 : Math.min(current + 1, count - 1);
  if (key === "ArrowLeft") return current === null ? count - 1 : Math.max(current - 1, 0);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "Escape") return null;
  return undefined;
};

// ───────── Tarjeta con "Ver tabla" ─────────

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

// ───────── Leyenda ─────────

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

// ───────── Líneas (crosshair + tooltip con todas las series) ─────────

// Anchor to the roomier side of the cursor. On narrow charts the tooltip may span the plot.
const tooltipPosition = (x: number, width: number) => {
  if (width < 440) return x > width / 2 ? { left: 0 } : { right: 0 };
  return x > width / 2 ? { right: width - x + 12 } : { left: x + 12 };
};

export interface Series {
  key: string;
  label: string;
  color: string;
}

export function LineChart<T extends { day: string }>({
  data,
  series,
  format,
  height: requestedHeight = 200,
  area = false,
  xLabel,
}: {
  data: T[];
  series: Series[];
  format: (v: number | null) => string;
  height?: number;
  area?: boolean;
  /** Labels the x values when `day` is not an ISO date, such as "D7" for day marks. */
  xLabel?: (day: string) => string;
}) {
  const axisLabel = xLabel ?? shortDay;
  const titleOf = xLabel ?? dayTitle;
  const [ref, width] = useWidth();
  const height = width < 440 ? Math.min(requestedHeight, 220) : requestedHeight;
  const [hover, setHover] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const h = height - 8 - 24;
  const val = (row: T, key: string) => {
    const v = (row as Record<string, unknown>)[key];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const values = data.flatMap((d) => series.map((s) => val(d, s.key))).filter((v): v is number => v !== null);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values, 1));
  const lo = ticks[0] as number;
  const hi = ticks[ticks.length - 1] as number;
  const y = (v: number) => h - ((v - lo) / (hi - lo)) * h;
  // Etiquetas directas al final (2-4 series) solo si no chocan; si no, leyenda + tooltip.
  // Hoy (parcial) se dibuja aparte, discontinuo: si no, parece una caída al final.
  const partial = data.length >= 2 && isPartialDay((data[data.length - 1] as T).day);
  const lastFull = partial ? data.length - 2 : data.length - 1;
  const endLabels = useMemo(() => {
    if (width < 440 || series.length < 2 || series.length > 4 || data.length === 0 || series.some((s) => s.label.length > 13))
      return [];
    const last = data[lastFull] as T;
    const ends = series
      .map((s) => ({ s, v: val(last, s.key) }))
      .filter((e): e is { s: Series; v: number } => e.v !== null)
      .map((e) => ({ ...e, py: y(e.v) }))
      .sort((a, b) => a.py - b.py);
    const apart = ends.every((e, i) => i === 0 || e.py - (ends[i - 1] as { py: number }).py >= 14);
    return apart ? ends : [];
    // val and y are recreated on every render from exactly these inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, series, lo, hi, h, lastFull, width]);
  const margin = { top: 8, right: endLabels.length > 0 ? 96 : 16, bottom: 24, left: 48 };
  const w = Math.max(width - margin.left - margin.right, 50);
  const x = (i: number) => (data.length <= 1 ? w / 2 : (i / (data.length - 1)) * w);
  const xLabelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(w / 70))));

  /** Runs of consecutive points with a value, up to the last full day. Gaps (null) split the line. */
  const runs = (key: string) => {
    const out: [number, number][][] = [];
    let run: [number, number][] = [];
    data.forEach((row, i) => {
      const v = i > lastFull ? null : val(row, key);
      if (v === null) {
        if (run.length > 0) out.push(run);
        run = [];
      } else run.push([x(i), y(v)]);
    });
    if (run.length > 0) out.push(run);
    return out;
  };
  const pt = ([px, py]: [number, number]) => `${px.toFixed(1)},${py.toFixed(1)}`;
  const path = (key: string) =>
    runs(key)
      .map((r) => "M" + r.map(pt).join("L"))
      .join("");
  // Each run closes on its own first and last x, so today (partial) and gaps never pull the fill down to zero.
  const areaPath = (key: string) => {
    const base = y(Math.max(lo, 0));
    return runs(key)
      .map(
        (r) =>
          `M${r.map(pt).join("L")}L${pt([(r[r.length - 1] as [number, number])[0], base])}L${pt([(r[0] as [number, number])[0], base])}Z`,
      )
      .join("");
  };

  const onMove = (clientX: number) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect || data.length === 0) return;
    const px = clientX - rect.left - margin.left;
    const i = Math.round((px / w) * (data.length - 1));
    setHover(Math.min(Math.max(i, 0), data.length - 1));
  };

  const hoverRow = hover !== null ? data[hover] : undefined;
  const tooltipLeft = hover !== null ? margin.left + x(hover) : 0;

  return (
    <div className="chart" ref={ref}>
      <Legend items={series.map((s) => ({ label: s.label, color: s.color }))} />
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`${tr("Chart of ", "Gráfico de ")}${series.map((s) => s.label).join(", ")}. ${keyHint()}`}
        tabIndex={0}
        onPointerMove={(e) => onMove(e.clientX)}
        onPointerLeave={() => setHover(null)}
        onBlur={() => {
          setHover(null);
          setAnnounce("");
        }}
        onKeyDown={(e) => {
          const next = stepDay(e.key, hover, data.length);
          if (next === undefined) return;
          e.preventDefault();
          setHover(next);
          const row = next === null ? undefined : data[next];
          setAnnounce(row ? `${titleOf(row.day)}: ${series.map((s) => `${s.label} ${format(val(row, s.key))}`).join(", ")}` : "");
        }}
      >
        <g transform={`translate(${margin.left},${margin.top})`}>
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={0}
                x2={w}
                y1={y(t)}
                y2={y(t)}
                stroke={t === 0 ? "var(--control)" : "var(--grid)"}
                strokeWidth={1}
                shapeRendering="crispEdges"
              />
              <text className="axis-text" x={-8} y={y(t)} dy="0.32em" textAnchor="end">
                {tickLabel(t)}
              </text>
            </g>
          ))}
          {data.map((d, i) =>
            i % xLabelEvery === 0 ? (
              <text key={d.day} className="axis-text" x={x(i)} y={h + 16} textAnchor="middle">
                {axisLabel(d.day)}
              </text>
            ) : null,
          )}
          {area &&
            series.length === 1 &&
            (() => {
              const s = series[0] as Series;
              const d = areaPath(s.key);
              if (!d || data.length < 2) return null;
              return <path d={d} fill={s.color} opacity={0.1} />;
            })()}
          {series.map((s) => (
            <path
              key={s.key}
              d={path(s.key)}
              fill="none"
              stroke={s.color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {partial &&
            series.map((s) => {
              const a = val(data[lastFull] as T, s.key);
              const b = val(data[data.length - 1] as T, s.key);
              if (a === null || b === null) return null;
              return (
                <line
                  key={`${s.key}-partial`}
                  x1={x(lastFull)}
                  y1={y(a)}
                  x2={x(data.length - 1)}
                  y2={y(b)}
                  stroke={s.color}
                  strokeWidth={2}
                  strokeDasharray="3 4"
                  strokeLinecap="round"
                  opacity={0.6}
                />
              );
            })}
          {endLabels.map((e) => (
            <g key={e.s.key}>
              <circle cx={x(lastFull)} cy={e.py} r={4} fill={e.s.color} stroke="var(--sheet)" strokeWidth={2} />
              <text className="end-label" x={x(data.length - 1) + 8} y={e.py} dy="0.32em">
                {e.s.label}
              </text>
            </g>
          ))}
          {hover !== null && hoverRow && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={0} y2={h} stroke="var(--control)" strokeWidth={1} />
              {series.map((s) => {
                const v = val(hoverRow, s.key);
                return v === null ? null : (
                  <circle key={s.key} cx={x(hover)} cy={y(v)} r={4} fill={s.color} stroke="var(--sheet)" strokeWidth={2} />
                );
              })}
            </g>
          )}
        </g>
      </svg>
      <div aria-live="polite" style={srOnly}>
        {announce}
      </div>
      {hover !== null && hoverRow && (
        <div className="tooltip" style={{ top: 24, ...tooltipPosition(tooltipLeft, width) }}>
          <div className="t-title">{titleOf(hoverRow.day)}</div>
          {series.map((s) => (
            <div className="t-row" key={s.key}>
              <i className="line-key" style={{ background: s.color }} />
              <strong>{format(val(hoverRow, s.key))}</strong>
              <span className="muted">{s.label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ───────── Columnas (una serie, con valores negativos) ─────────

export function ColumnChart<T extends { day: string }>({
  data,
  valueKey,
  label,
  format,
  height: requestedHeight = 180,
  color = "var(--trace)",
}: {
  data: T[];
  valueKey: keyof T & string;
  label: string;
  format: (v: number) => string;
  height?: number;
  color?: string;
}) {
  const [ref, width] = useWidth();
  const height = width < 440 ? Math.min(requestedHeight, 220) : requestedHeight;
  const [hover, setHover] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const margin = { top: 8, right: 8, bottom: 24, left: 48 };
  const w = Math.max(width - margin.left - margin.right, 50);
  const h = height - margin.top - margin.bottom;
  const num = (row: T) => Number(row[valueKey] ?? 0) || 0;
  const values = data.map(num);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values, 1));
  const lo = ticks[0] as number;
  const hi = ticks[ticks.length - 1] as number;
  const y = (v: number) => h - ((v - lo) / (hi - lo)) * h;
  const band = data.length > 0 ? w / data.length : w;
  const barW = Math.min(24, Math.max(band - 2, 1)); // 2px de separación entre barras contiguas
  const xLabelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(w / 70))));
  const r = Math.min(4, barW / 2);

  /** Barra con extremo de datos redondeado (4px) y base recta. */
  const barPath = (cx: number, v: number) => {
    const x0 = cx - barW / 2;
    const y0 = y(0);
    const y1 = y(v);
    if (Math.abs(y1 - y0) < 0.5) return "";
    const rr = Math.min(r, Math.abs(y1 - y0));
    if (v >= 0)
      return `M${x0},${y0}V${y1 + rr}Q${x0},${y1} ${x0 + rr},${y1}H${x0 + barW - rr}Q${x0 + barW},${y1} ${x0 + barW},${y1 + rr}V${y0}Z`;
    return `M${x0},${y0}V${y1 - rr}Q${x0},${y1} ${x0 + rr},${y1}H${x0 + barW - rr}Q${x0 + barW},${y1} ${x0 + barW},${y1 - rr}V${y0}Z`;
  };

  const hoverRow = hover !== null ? data[hover] : undefined;
  const hx = hover !== null ? margin.left + (hover + 0.5) * band : 0;

  return (
    <div className="chart" ref={ref}>
      {/* One Tab stop for the whole chart: arrows move between days and the live region reads date and value. */}
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`${tr("Column chart of ", "Gráfico de columnas: ")}${label}. ${keyHint()}`}
        tabIndex={0}
        onBlur={() => {
          setHover(null);
          setAnnounce("");
        }}
        onKeyDown={(e) => {
          const next = stepDay(e.key, hover, data.length);
          if (next === undefined) return;
          e.preventDefault();
          setHover(next);
          const row = next === null ? undefined : data[next];
          setAnnounce(row ? `${dayTitle(row.day)}: ${format(num(row))} ${label}` : "");
        }}
      >
        <g transform={`translate(${margin.left},${margin.top})`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={0} x2={w} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth={1} shapeRendering="crispEdges" />
              <text className="axis-text" x={-8} y={y(t)} dy="0.32em" textAnchor="end">
                {tickLabel(t)}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = (i + 0.5) * band;
            return (
              <g key={d.day}>
                <path
                  d={barPath(cx, num(d))}
                  fill={color}
                  opacity={(hover === null || hover === i ? 1 : 0.75) * (isPartialDay(d.day) ? 0.45 : 1)}
                />
                {/* Zona de hover: toda la banda, mayor que la barra. */}
                <rect
                  x={i * band}
                  y={0}
                  width={band}
                  height={h}
                  fill="transparent"
                  onPointerEnter={() => setHover(i)}
                  onPointerLeave={() => setHover(null)}
                />
                {i % xLabelEvery === 0 && (
                  <text className="axis-text" x={cx} y={h + 16} textAnchor="middle">
                    {shortDay(d.day)}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={0} x2={w} y1={y(0)} y2={y(0)} stroke="var(--control)" strokeWidth={1} shapeRendering="crispEdges" />
        </g>
      </svg>
      <div aria-live="polite" style={srOnly}>
        {announce}
      </div>
      {hoverRow && (
        <div className="tooltip" style={{ top: 8, ...tooltipPosition(hx, width) }}>
          <div className="t-title">{dayTitle(hoverRow.day)}</div>
          <div className="t-row">
            <i className="swatch" style={{ background: color }} />
            <strong>{format(num(hoverRow))}</strong>
            <span className="muted">{label}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────── Barras horizontales ordenadas ─────────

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

// ───────── Cifras ─────────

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
