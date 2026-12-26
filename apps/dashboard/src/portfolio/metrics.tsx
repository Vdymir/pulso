// Figures across apps and what each app adds to them.
import { type ReactNode, useState } from "react";
import type { Module, Portfolio as PortfolioData } from "../api.ts";
import { latestReleases } from "../attention.ts";
import { isPartialDay, keyHint, stepDay, useWidth } from "../charts.tsx";
import { money, netOf, pct, shortDay } from "../format.ts";
import type { Compared } from "../hooks.ts";
import { LevelIcon } from "../level.tsx";
import { tr } from "../locale.ts";
import { modulesOf } from "../modules.ts";
import { splitDaily } from "../period.ts";
import type { ReleaseHealth } from "../tabs/Releases.tsx";

export type App = PortfolioData["apps"][number];
export type Day = App["daily"][number];

export const active = (d: Day) => d.users > 0 || d.revenue !== 0 || !!d.refunds;
const net = (days: Day[]) => days.reduce((sum, d) => sum + netOf(d), 0);
/** Net revenue of the complete days against those before, or undefined when there is not enough before to compare. */
export const netChange = (daily: Day[], days: number): Compared | undefined => {
  const split = splitDaily(daily, days, active);
  return split?.comparable ? { now: net(split.recent), before: net(split.earlier) } : undefined;
};

/** Whether an app shows what a module measures. */
export const uses = (app: Pick<App, "modules">, module: Module) => modulesOf(app).includes(module);

/** One day after another, added up over the apps that show each figure. */
export const addUp = (apps: App[]): Day[] =>
  (apps[0]?.daily ?? []).map((d, i) => ({
    day: d.day,
    users: apps.reduce((sum, a) => sum + (uses(a, "analytics") ? (a.daily[i]?.users ?? 0) : 0), 0),
    revenue: apps.reduce((sum, a) => sum + (uses(a, "revenue") ? (a.daily[i]?.revenue ?? 0) : 0), 0),
    refunds: apps.reduce((sum, a) => sum + (uses(a, "revenue") ? (a.daily[i]?.refunds ?? 0) : 0), 0),
  }));

/** The next round number, so the shared scale can be said in words. */
export const roundUp = (max: number) => {
  if (!(max > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => k * power >= max * 0.999) ?? 10) * power;
};

/** A round amount without its empty cents. */
export const whole = (n: number) => money(n).replace(/[.,]00(?=\D*$)/, "");

const HEIGHT = 44;

/**
 * A figure and its trace. Every app draws a metric on the same scale, `max`, so equal heights are equal amounts.
 * Pointing at a day, or reaching it with the arrow keys, puts that day in the place of the figure.
 */
export const Metric = ({
  name,
  app,
  reading,
  change,
  daily,
  value,
  max,
  format,
  bars = false,
}: {
  name: string;
  app: string;
  reading: string;
  change: ReactNode;
  daily: Day[];
  value: (day: Day) => number;
  max: number;
  format: (n: number) => string;
  bars?: boolean;
}) => {
  const [ref, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const [announced, setAnnounced] = useState("");
  const n = daily.length;
  const day = at === null ? undefined : daily[at];
  const band = width / Math.max(n, 1);
  const x = (i: number) => (i + 0.5) * band;
  // More refunds than sales are not drawn below the line: the scale is about size, and the figure has the sign.
  const y = (v: number) => HEIGHT - 1 - (Math.max(0, Math.min(v, max)) / max) * (HEIGHT - 4);
  const partial = n > 1 && isPartialDay((daily[n - 1] as Day).day);
  const last = partial ? n - 2 : n - 1;
  const point = (i: number) => `${x(i).toFixed(1)},${y(value(daily[i] as Day)).toFixed(1)}`;
  const clear = () => {
    setAt(null);
    setAnnounced("");
  };
  return (
    <div className="app-metric">
      <div>
        <span className="app-label">{name}</span>
        <span className="figure">{day ? format(value(day)) : reading}</span>
        <span className="sub">{day ? shortDay(day.day) : change}</span>
      </div>
      <div
        ref={ref}
        className="app-trace rec-trace"
        role="img"
        tabIndex={0}
        aria-label={`${tr(`${name} per day in ${app}`, `${name} por día en ${app}`)}. ${keyHint()}`}
        onPointerDown={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setAt(Math.min(n - 1, Math.max(0, Math.floor((e.clientX - box.left) / band))));
        }}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setAt(Math.min(n - 1, Math.max(0, Math.floor((e.clientX - box.left) / band))));
        }}
        onPointerLeave={clear}
        onPointerCancel={clear}
        onBlur={clear}
        onKeyDown={(e) => {
          const next = stepDay(e.key, at, n);
          if (next === undefined) return;
          e.preventDefault();
          setAt(next);
          const read = next === null ? undefined : daily[next];
          setAnnounced(read ? `${shortDay(read.day)}: ${format(value(read))}` : "");
        }}
      >
        <svg width={width} height={HEIGHT} aria-hidden="true">
          {daily.map((d, i) =>
            new Date(`${d.day}T00:00:00Z`).getUTCDay() === 1 ? (
              <line key={d.day} className="rec-grid" x1={x(i)} x2={x(i)} y1={0} y2={HEIGHT} />
            ) : null,
          )}
          <line className="rec-grid" x1={0} x2={width} y1={HEIGHT - 0.5} y2={HEIGHT - 0.5} />
          {bars ? (
            daily.map((d, i) =>
              value(d) > 0 ? (
                <rect
                  key={d.day}
                  className="rec-bar"
                  x={x(i) - Math.max(band * 0.56, 1.5) / 2}
                  y={Math.min(y(value(d)), HEIGHT - 2)}
                  width={Math.max(band * 0.56, 1.5)}
                  height={Math.max(HEIGHT - 1 - y(value(d)), 1)}
                  opacity={partial && i === n - 1 ? 0.55 : undefined}
                />
              ) : null,
            )
          ) : (
            <>
              {last > 0 && <path className="rec-line" d={`M${Array.from({ length: last + 1 }, (_, i) => point(i)).join("L")}`} />}
              {partial && <path className="rec-line rec-today" d={`M${point(n - 2)}L${point(n - 1)}`} />}
            </>
          )}
          {at !== null && <line className="rec-cursor" x1={x(at)} x2={x(at)} y1={0} y2={HEIGHT} />}
        </svg>
      </div>
      <span className="visually-hidden" aria-live="polite">
        {announced}
      </span>
    </div>
  );
};

/** Crash-free sessions on the latest release, which is what people run now, with the period's figure when it differs. */
export const Stability = ({ app, health, days }: { app: App; health: ReleaseHealth | null; days: number }) => {
  const latest = health ? latestReleases(health) : [];
  const sessions = latest.reduce((sum, l) => sum + l.release.sessions, 0);
  const crashed = latest.reduce((sum, l) => sum + l.release.crashedSessions, 0);
  const versions = [...new Set(latest.map((l) => l.release.version))];
  const value = sessions > 0 ? 1 - crashed / sessions : app.crashFreeSessions;
  const overall = pct(app.crashFreeSessions);
  const level = value === null || value >= 0.995 ? null : value >= 0.98 ? "watch" : "act";
  const scope =
    sessions === 0
      ? value !== null && tr(`in ${days} days`, `en ${days} días`)
      : (versions.length === 1
          ? tr(`on ${versions[0]}`, `en la ${versions[0]}`)
          : tr("on the latest releases", "en las últimas versiones")) +
        (overall === pct(value) ? "" : tr(`, ${overall} in all`, `, ${overall} en total`));
  return (
    <div className="app-stability">
      <span className="app-label">{tr("Crash-free sessions", "Sesiones sin fallos")}</span>
      <span className={`figure${level ? ` status ${level}` : ""}`}>
        {level && <LevelIcon level={level} />}
        {pct(value)}
      </span>
      <span className="sub">{scope}</span>
    </div>
  );
};
