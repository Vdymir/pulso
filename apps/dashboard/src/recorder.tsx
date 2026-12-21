import { type ReactNode, useEffect, useRef, useState } from "react";
import { type Column, DataTable, isPartialDay, keyHint, stepDay, useWidth } from "./charts.tsx";
import { shortDay } from "./format.ts";
import type { ReleaseFlag } from "./hooks.ts";
import { locale, tr } from "./locale.ts";

type Value = number | null;

/** One signal of the recorder: a trace with its reading at the left. */
export interface Channel {
  name: string;
  /** Makes the name a link to its section. */
  href?: string;
  /** One value per day. Null is a gap, not a zero. */
  values: Value[];
  /** The previous period, day by day. Ignored unless it has as many days as `values`. */
  before?: Value[];
  kind?: "line" | "bars";
  tone?: "trace" | "critical";
  format: (n: number) => string;
  /** The figure for the whole period. While someone points at a day, that day's value takes its place. */
  reading: ReactNode;
  /** Usually `<Change>`. */
  change?: ReactNode;
  /** One fact that explains the figure. Hidden on phones. */
  note?: ReactNode;
  /** The scale, when it does not start at zero. See `crashFreeDomain`. */
  domain?: [number, number];
  /** 88 px by default. Phones always use 60. */
  height?: number;
}

/** A crash-free scale: from the first of 98, 95, 90, 75, 50 or 0% that fits under every value, up to 100%. */
export const crashFreeDomain = (...series: (readonly Value[] | undefined)[]): [number, number] => {
  const lowest = Math.min(1, ...series.flatMap((s) => (s ?? []).filter((v) => v !== null)));
  return [[0.98, 0.95, 0.9, 0.75, 0.5].find((floor) => floor <= lowest) ?? 0, 1];
};

const TOP = 8;
const NARROW = 560;

/** The next round number, so the scale ends on something easy to read. */
const nice = (max: number) => {
  const power = 10 ** Math.floor(Math.log10(max));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => k * power >= max * 0.999) ?? 10) * power;
};

const numbers = (values: readonly Value[]) => values.filter((v): v is number => v !== null && Number.isFinite(v));
const beforeOf = (c: Channel) => (c.before?.length === c.values.length && numbers(c.before).length > 0 ? c.before : undefined);

const domainOf = (c: Channel): [number, number] => {
  if (c.domain) return c.domain;
  const all = numbers([...c.values, ...(beforeOf(c) ?? [])]);
  const low = Math.min(0, ...all);
  const high = Math.max(0, ...all);
  return [low < 0 ? -nice(-low) : 0, high > 0 ? nice(high) : low < 0 ? 0 : 1];
};

/** "$200" for "$200.00": a scale only has round numbers. */
const tick = (c: Channel, n: number) => c.format(n).replace(locale === "es" ? /,0+(?!\d)/ : /\.0+(?!\d)/, "");

const isMonday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() === 1;
const spoken = (name: string) => (/^.\p{Lu}/u.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1));

interface Flag extends ReleaseFlag {
  i: number;
  /** Where its version goes, or null when a newer one needs the room. */
  text: { x: number; anchor: "start" | "end"; from: number; to: number } | null;
}

/**
 * Places the release flags. A release seen on the first day is left out, because it may be older than the range. Every
 * other one keeps its line; when versions would collide the newer one is written, and with more than six only three.
 */
export const placeFlags = (
  releases: readonly ReleaseFlag[],
  days: readonly string[],
  x: (i: number) => number,
  width: number,
) => {
  const flags = releases
    .map((r): Flag => ({ ...r, i: days.indexOf(r.day), text: null }))
    .filter((r) => r.i > 0)
    .sort((a, b) => a.i - b.i);
  const most = flags.length > 6 ? 3 : flags.length;
  const taken: { from: number; to: number }[] = [];
  for (const flag of flags.toReversed().slice(0, most)) {
    const size = flag.label.length * 6.6;
    const at = x(flag.i);
    const left = at + 11 + size > width;
    const from = left ? at - 6 - size : at;
    const to = left ? at + 9 : at + 11 + size;
    if (from < 0 || taken.some((t) => from < t.to + 6 && to > t.from - 6)) continue;
    taken.push({ from, to });
    flag.text = { x: left ? at - 6 : at + 11, anchor: left ? "end" : "start", from, to };
  }
  return flags;
};

/**
 * Pulso's main chart: several signals on one time axis, with the releases that cross them all. The figures at the left
 * are the tooltip: pointing at a day, or reading it with the arrow keys, changes them to that day.
 */
export const Recorder = ({
  days,
  channels,
  releases = [],
  label,
}: {
  /** ISO dates in UTC, oldest first. */
  days: string[];
  channels: Channel[];
  /** From `useReleases`. */
  releases?: ReleaseFlag[];
  /** What the chart shows, for screen readers. */
  label: string;
}) => {
  const [ref, width] = useWidth();
  const [day, setDay] = useState<number | null>(null);
  const [announced, setAnnounced] = useState("");
  const surface = useRef<HTMLDivElement>(null);
  const touching = useRef(false);

  // A finger leaves the reading in place when it lifts, so the next tap elsewhere has to clear it.
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!touching.current || surface.current?.contains(e.target as Node)) return;
      touching.current = false;
      setDay(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);

  const n = days.length;
  const current = day !== null && day < n ? day : null;
  const narrow = width < NARROW;
  const scales = channels.map((c) => {
    const [lo, hi] = domainOf(c);
    return { lo, hi, top: tick(c, hi), bottom: tick(c, lo) };
  });
  const gutter = Math.max(40, ...scales.flatMap((s) => [s.top, s.bottom]).map((text) => text.length * 6.2 + 6));
  const plot = Math.max(width - gutter, 40);
  const band = plot / Math.max(n, 1);
  const x = (i: number) => (i + 0.5) * band;
  const partial = n > 1 && isPartialDay(days[n - 1] as string);
  const flags = placeFlags(releases, days, x, plot);

  const pointAt = (e: React.PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (n === 0) return;
    setDay(Math.min(n - 1, Math.max(0, Math.floor((e.clientX - box.left) / band))));
  };
  const clear = () => {
    setDay(null);
    setAnnounced("");
  };
  const read = (i: number) => {
    const values = channels.map((c) => {
      const v = c.values[i];
      return `${spoken(c.name)} ${typeof v === "number" ? c.format(v) : tr("no data", "sin datos")}`;
    });
    const today = partial && i === n - 1 ? tr(" (today, in progress)", " (hoy, en curso)") : "";
    return `${shortDay(days[i] as string)}${today}: ${values.join(", ")}`;
  };

  let lastLabel = -Infinity;
  const ghosts = channels.filter((c) => beforeOf(c));
  return (
    <div className="rec">
      <div className="rec-body">
        <div className="rec-axis">
          <span />
          <div ref={ref}>
            <svg width={width} height={36} aria-hidden="true">
              {days.map((d, i) => {
                const half = 21;
                const at = Math.max(x(i), half);
                if (!isMonday(d) || at - lastLabel < 56 || at + half > plot + gutter) return null;
                // The flag's line crosses this row, and its version may reach down to it.
                if (flags.some((f) => Math.abs(x(f.i) - at) < half + 5)) return null;
                lastLabel = at;
                return (
                  <text key={d} x={at} y={32} textAnchor="middle">
                    {shortDay(d)}
                  </text>
                );
              })}
              {flags.map((f) => (
                <g key={f.label}>
                  <line className="rec-release" x1={x(f.i)} x2={x(f.i)} y1={3} y2={36} />
                  <path className="rec-flag" d={`M${x(f.i)} 3h7l-2 4 2 4h-7z`} />
                  {f.text && (
                    <text className="rec-version" x={f.text.x} y={12} textAnchor={f.text.anchor}>
                      {f.label}
                    </text>
                  )}
                </g>
              ))}
            </svg>
          </div>
        </div>
        {channels.map((c, at) => {
          const scale = scales[at] as (typeof scales)[number];
          const previous = beforeOf(c);
          const value = current === null ? null : c.values[current];
          const earlier = current === null ? null : previous?.[current];
          return (
            <div className="chan" key={c.name} role="group" aria-label={c.name}>
              <div className="chan-label">
                {c.href ? <a href={c.href}>{c.name}</a> : <span className="chan-name">{c.name}</span>}
                {/* Both readings share one cell, so pointing at a day never changes the height of the row. */}
                <div className="chan-reading">
                  <div className={current === null ? undefined : "resting"}>
                    <p>
                      <span className="figure">{c.reading}</span> {c.change}
                    </p>
                    <p className="sub">{c.note}</p>
                  </div>
                  {current !== null && (
                    <div aria-hidden="true">
                      <p>
                        <span className="figure">{typeof value === "number" ? c.format(value) : "—"}</span>{" "}
                        <span className="chan-day">{shortDay(days[current] as string)}</span>
                      </p>
                      {previous && (
                        <p className="sub">
                          {tr(`${n} days before: `, `${n} días antes: `)}
                          {typeof earlier === "number" ? c.format(earlier) : "—"}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <Trace
                channel={c}
                before={previous}
                scale={scale}
                geometry={{ width, plot, band, x, height: narrow ? 60 : (c.height ?? 88) }}
                days={days}
                flags={flags}
                partial={partial}
                current={current}
              />
            </div>
          );
        })}
        {/* One Tab stop over every trace: the pointer and the arrow keys move all of them together. */}
        <div
          ref={surface}
          className="rec-surface"
          role="img"
          tabIndex={0}
          aria-label={`${label}. ${keyHint()}`}
          onPointerDown={(e) => {
            touching.current = e.pointerType === "touch";
            pointAt(e);
          }}
          onPointerMove={pointAt}
          onPointerLeave={(e) => {
            if (e.pointerType !== "touch") clear();
          }}
          // The browser took the gesture over to scroll the page.
          onPointerCancel={clear}
          onBlur={clear}
          onKeyDown={(e) => {
            const next = stepDay(e.key, current, n);
            if (next === undefined) return;
            e.preventDefault();
            setDay(next);
            setAnnounced(next === null ? "" : read(next));
          }}
        />
      </div>
      <div className="visually-hidden" aria-live="polite">
        {announced}
      </div>
      <p className="rec-key">
        {ghosts.some((c) => c.kind !== "bars") && (
          <span>
            <i className="ghost-line" />
            {tr(`${n} days before, lines`, `${n} días antes, líneas`)}
          </span>
        )}
        {ghosts.some((c) => c.kind === "bars") && (
          <span>
            <i className="ghost-bar" />
            {tr(`${n} days before, bars`, `${n} días antes, barras`)}
          </span>
        )}
        {partial && (
          <span>{tr("Today is paler or dashed: still in progress", "Hoy va más claro o discontinuo: aún no ha acabado")}</span>
        )}
        {flags.length > 0 && (
          <span>
            <i className="release-line" />
            {tr("First session of a release", "Primera sesión de una versión")}
          </span>
        )}
        {days.some(isMonday) && <span>{tr("Vertical lines are Mondays, UTC", "Las líneas verticales son lunes, UTC")}</span>}
      </p>
    </div>
  );
};

/** The drawing of one channel. Everything it shows is also in the readings, so screen readers skip it. */
const Trace = ({
  channel: c,
  before,
  scale: { lo, hi, top, bottom },
  geometry: { width, plot, band, x, height },
  days,
  flags,
  partial,
  current,
}: {
  channel: Channel;
  before: Value[] | undefined;
  scale: { lo: number; hi: number; top: string; bottom: string };
  geometry: { width: number; plot: number; band: number; x: (i: number) => number; height: number };
  days: string[];
  flags: Flag[];
  partial: boolean;
  current: number | null;
}) => {
  const n = c.values.length;
  const y = (v: number) => TOP + (1 - (Math.min(Math.max(v, lo), hi) - lo) / (hi - lo)) * (height - TOP - 1);
  const zero = y(Math.max(lo, 0));
  const bars = c.kind === "bars";
  const tone = `rec-${c.tone ?? "trace"}`;
  const lastFull = partial ? n - 2 : n - 1;

  /** The line up to a day. Gaps split it, and a value alone between two gaps becomes a dot. */
  const line = (values: readonly Value[], to: number) => {
    let d = "";
    const dots: number[] = [];
    for (let i = 0; i <= to; i++) {
      const v = values[i];
      if (typeof v !== "number") continue;
      const joined = i > 0 && typeof values[i - 1] === "number";
      d += `${joined ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      if (!joined && (i === to || typeof values[i + 1] !== "number")) dots.push(i);
    }
    return { d, dots };
  };
  const main = line(c.values, lastFull);
  const ghost = before && !bars ? line(before, n - 1) : null;
  const bar = Math.max(before ? band * 0.56 : Math.min(band - 2, 18), 1.5);
  const today = c.values[n - 1];
  const yesterday = c.values[lastFull];
  const pointed = current === null ? null : c.values[current];
  return (
    <svg className="rec-plot" width={width} height={height} aria-hidden="true">
      {days.map((d, i) => (isMonday(d) ? <line key={d} className="rec-grid" x1={x(i)} x2={x(i)} y1={0} y2={height} /> : null))}
      <line className="rec-grid" x1={0} x2={plot} y1={TOP} y2={TOP} />
      <text x={width} y={TOP + 4} textAnchor="end">
        {top}
      </text>
      <text x={width} y={height - 2} textAnchor="end">
        {bottom}
      </text>
      {flags.map((f) => (
        <line key={f.label} className="rec-release" x1={x(f.i)} x2={x(f.i)} y1={0} y2={height} />
      ))}
      {bars &&
        before?.map((v, i) =>
          v ? (
            <rect
              key={i}
              className="rec-ghost-bar"
              x={x(i) - band / 2}
              y={Math.min(y(v), zero)}
              width={band}
              height={Math.abs(zero - y(v))}
            />
          ) : null,
        )}
      {bars &&
        c.values.map((v, i) =>
          v ? (
            <rect
              key={i}
              className={`rec-bar ${tone}`}
              x={x(i) - bar / 2}
              y={Math.min(y(v), zero)}
              width={bar}
              height={Math.max(Math.abs(zero - y(v)), 1)}
              rx={Math.min(2, bar / 2)}
              opacity={partial && i === n - 1 ? 0.55 : undefined}
            />
          ) : null,
        )}
      {ghost && <path className="rec-ghost" d={ghost.d} />}
      {!bars && (
        <>
          <path className={`rec-line ${tone}`} d={main.d} />
          {main.dots.map((i) => (
            <circle key={i} className={`rec-dot ${tone}`} cx={x(i)} cy={y(c.values[i] as number)} r={2} />
          ))}
          {partial && typeof today === "number" && typeof yesterday === "number" && (
            <path
              className={`rec-line rec-today ${tone}`}
              d={`M${x(n - 2).toFixed(1)},${y(yesterday).toFixed(1)}L${x(n - 1).toFixed(1)},${y(today).toFixed(1)}`}
            />
          )}
        </>
      )}
      <line
        className={bars ? "rec-base" : "rec-grid"}
        x1={0}
        x2={plot}
        y1={bars ? zero : height - 0.5}
        y2={bars ? zero : height - 0.5}
      />
      {current !== null && (
        <>
          <line className="rec-cursor" x1={x(current)} x2={x(current)} y1={0} y2={height} />
          {typeof pointed === "number" && !bars && (
            <circle className={`rec-point ${tone}`} cx={x(current)} cy={y(pointed)} r={4} />
          )}
        </>
      )}
    </svg>
  );
};

/** The recorder as a table, newest day first: each channel with its previous period. Goes in `<Section table>`. */
export const RecorderTable = ({ days, channels }: { days: string[]; channels: Channel[] }) => {
  const cell = (c: Channel, v: Value | undefined) => (typeof v === "number" ? c.format(v) : "—");
  const columns: Column<number>[] = [
    { key: "day", label: tr("Day", "Día"), render: (i) => days[i] },
    ...channels.flatMap((c, at): Column<number>[] => {
      const before = beforeOf(c);
      const own: Column<number> = { key: `${at}`, label: c.name, num: true, render: (i) => cell(c, c.values[i]) };
      if (!before) return [own];
      const label = tr(`${c.name}, before`, `${c.name}, antes`);
      return [own, { key: `${at}-before`, label, num: true, render: (i) => <span className="muted">{cell(c, before[i])}</span> }];
    }),
  ];
  return <DataTable rows={days.map((_, i) => i).toReversed()} columns={columns} />;
};
