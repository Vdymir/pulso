// Scales, sizes and texts that the plotted charts share.
import { decimal, locale, tr } from "../locale.ts";
import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { shortDay } from "../format.ts";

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

/** Round ticks for the Y axis. */
export const niceTicks = (min: number, max: number, count = 4) => {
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

export const tickLabel = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${decimal(v / 1_000_000, a >= 10_000_000 ? 0 : 1)}M`;
  if (a >= 10_000) return `${Math.round(v / 1000)}K`;
  return new Intl.NumberFormat(locale).format(v);
};

/** The server groups by UTC day: today is still in progress and cannot be compared. */
export const isPartialDay = (day: string) => day === new Date().toISOString().slice(0, 10);
export const dayTitle = (day: string) =>
  isPartialDay(day) ? `${shortDay(day)}${tr(" · today, in progress", " · hoy, en curso")}` : shortDay(day);

/** Hidden from sight, still read by screen readers. Inline so charts need no extra stylesheet rule. */
export const srOnly: CSSProperties = {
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

// Anchor to the roomier side of the cursor. On narrow charts the tooltip may span the plot.
export const tooltipPosition = (x: number, width: number) => {
  if (width < 440) return x > width / 2 ? { left: 0 } : { right: 0 };
  return x > width / 2 ? { right: width - x + 12 } : { left: x + 12 };
};

export interface Series {
  key: string;
  label: string;
  color: string;
}
