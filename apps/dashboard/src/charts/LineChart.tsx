// Lines over time, with a crosshair and one tooltip for every series.
import { tr } from "../locale.ts";
import { useMemo, useState } from "react";
import { shortDay } from "../format.ts";
import {
  dayTitle,
  isPartialDay,
  keyHint,
  niceTicks,
  type Series,
  srOnly,
  stepDay,
  tickLabel,
  tooltipPosition,
  useWidth,
} from "./plot.tsx";
import { Legend } from "../charts.tsx";

export function LineChart<T extends { day: string }>({
  data,
  series,
  format,
  height: requestedHeight = 200,
  area = false,
  xLabel,
  xTitle,
}: {
  data: T[];
  series: Series[];
  format: (v: number | null) => string;
  height?: number;
  area?: boolean;
  /** Labels the x values when `day` is not an ISO date, such as "D7" for day marks. */
  xLabel?: (day: string) => string;
  /** The longer text of the tooltip and of screen readers, when `xLabel` is too short to stand alone. */
  xTitle?: (day: string) => string;
}) {
  const axisLabel = xLabel ?? shortDay;
  const titleOf = xTitle ?? xLabel ?? dayTitle;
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
  // Direct labels at the end (2-4 series) only if they do not collide; otherwise legend and tooltip.
  // Today (partial) is drawn apart and dashed: otherwise it looks like a drop at the end.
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- val and y are recreated on every render from exactly these inputs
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
