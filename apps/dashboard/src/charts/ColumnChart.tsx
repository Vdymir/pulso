// Columns for one series, which may go below zero.
import { tr } from "../locale.ts";
import { useState } from "react";
import { shortDay } from "../format.ts";
import { dayTitle, isPartialDay, keyHint, niceTicks, srOnly, stepDay, tickLabel, tooltipPosition, useWidth } from "./plot.tsx";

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
  const barW = Math.min(24, Math.max(band - 2, 1)); // 2px between neighboring bars
  const xLabelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(w / 70))));
  const r = Math.min(4, barW / 2);

  /** A bar with a rounded data end (4px) and a straight base. */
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
