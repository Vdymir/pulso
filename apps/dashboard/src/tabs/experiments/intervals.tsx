// Confidence intervals and the choice between comparing two arms and comparing all.
import type { ReactNode } from "react";
import type { ExperimentArm, ExperimentComparison } from "../../api.ts";
import { money, pct } from "../../format.ts";
import { decimal, tr } from "../../locale.ts";
import { pp } from "./common.tsx";

type Bounds = { low: number; high: number };
type Tone = "good" | "bad" | null;

/** One scale for every interval that is read together, with zero always on it and room for the figures at the ends. */
export const intervalScale = (all: readonly Bounds[]): [number, number] => {
  const low = Math.min(0, ...all.map((b) => b.low));
  const high = Math.max(0, ...all.map((b) => b.high));
  const room = (high - low || 1) * 0.16;
  return [low - room, high + room];
};

/** Green or red only when the whole interval is on one side of zero. One that includes zero proves nothing. */
export const intervalTone = ({ low, high }: Bounds, better: "up" | "down"): Tone =>
  low > 0 ? (better === "up" ? "good" : "bad") : high < 0 ? (better === "down" ? "good" : "bad") : null;

const signed = (n: number, text: string) => (n > 0 ? `+${text}` : n < 0 ? `−${text}` : text);
/** "+10.5": percentage points of a ratio. */
export const points = (x: number) => signed(Number((x * 100).toFixed(1)), decimal(Math.abs(x * 100), 1));
export const dollars = (x: number) => signed(Number(x.toFixed(2)), money(Math.abs(x)));

/** A 95% interval as a line with its two ends written, the best estimate as a dot, and a mark at zero. */
export const Interval = ({
  low,
  high,
  point,
  scale: [from, to],
  tone,
  format,
  zero = false,
}: Bounds & { point: number; scale: [number, number]; tone: Tone; format: (n: number) => string; zero?: boolean }) => {
  const at = (v: number) => ((v - from) / (to - from)) * 100;
  const left = (v: number) => ({ left: `${at(v)}%` });
  const tight = at(high) - at(low) < 22;
  const crowded = [low, high].some((v) => Math.abs(at(v) - at(0)) < 12) || (tight && Math.abs(at(point) - at(0)) < 24);
  return (
    <div
      className={`interval${tone ? ` ${tone}` : ""}${tight ? " tight" : ""}`}
      role="img"
      aria-label={tr(
        `${format(point)}, 95% interval from ${format(low)} to ${format(high)}`,
        `${format(point)}, intervalo del 95 % de ${format(low)} a ${format(high)}`,
      )}
    >
      <i className="interval-zero" style={left(0)} />
      <i className="interval-line" style={{ ...left(low), width: `${at(high) - at(low)}%` }} />
      <i className="interval-point" style={left(point)} />
      <em style={left(low)}>{format(low)}</em>
      {zero && !crowded && <em style={left(0)}>0</em>}
      <em style={left(high)}>{format(high)}</em>
    </div>
  );
};

const sideText = ({ low, high }: Bounds) =>
  low > 0
    ? tr("The whole interval is above zero.", "Todo el intervalo está por encima de cero.")
    : high < 0
      ? tr("The whole interval is below zero.", "Todo el intervalo está por debajo de cero.")
      : tr("The interval includes zero.", "El intervalo incluye el cero.");

type Compared = ExperimentArm & { vsControl: ExperimentComparison };
export const comparedArms = (arms: readonly ExperimentArm[]) => arms.filter((a): a is Compared => !!a.vsControl);

/** How each variant moved one metric, on one scale. A single variant gets the large figure. */
export const Effect = ({
  title,
  arms,
  bounds,
  format,
  detail,
  decided,
}: {
  title: ReactNode;
  arms: Compared[];
  bounds: (c: ExperimentComparison) => Bounds & { point: number };
  format: (n: number, long?: boolean) => string;
  detail: (a: Compared) => string;
  /** Before there is a verdict nothing is colored: an early interval that misses zero is not a result. */
  decided: boolean;
}) => {
  const scale = intervalScale(arms.map((a) => bounds(a.vsControl)));
  return (
    <div>
      <h3>{title}</h3>
      {arms.map((a) => {
        const b = bounds(a.vsControl);
        const text = format(b.point, true);
        return (
          <div key={a.variant} className="experiment-effect">
            {arms.length === 1 ? (
              <p className="figure">{text}</p>
            ) : (
              <p>
                <strong>{a.variant}</strong> {text}
              </p>
            )}
            <Interval {...b} scale={scale} tone={decided ? intervalTone(b, "up") : null} format={(n) => format(n)} zero />
            <p className="sub">
              {detail(a)} {sideText(b)}
            </p>
          </div>
        );
      })}
    </div>
  );
};

/** One variant against the control outside a saved experiment. It is never colored: nothing checked its split. */
export function VersusControl({ variant, c, scale }: { variant: string; c: ExperimentComparison; scale: [number, number] }) {
  const winner = c.low > 0 ? variant : c.high < 0 ? c.control : null;
  return (
    <div className="experiment-versus" data-testid={`versus-${variant}`}>
      <h3>
        {variant} {tr("vs.", "frente a")} {c.control}: {pp(c.difference)} {tr("percentage points", "puntos porcentuales")}
        {c.relativeLift !== null && ` (${c.relativeLift > 0 ? "+" : ""}${pct(c.relativeLift)} ${tr("relative", "relativo")})`}
      </h3>
      <Interval low={c.low} high={c.high} point={c.difference} scale={scale} tone={null} format={points} zero />
      <p>
        {winner
          ? tr("The difference favors ", "La diferencia favorece a ") + winner + "."
          : tr(
              "The interval includes zero. There is no clear difference yet.",
              "El intervalo incluye cero. Aún no se distingue una diferencia.",
            )}{" "}
        {c.lowSample &&
          tr(
            "Low sample: an arm has fewer than 100 users, so the interval is still wide.",
            "Muestra baja: un grupo tiene menos de 100 usuarios y el intervalo aún es amplio.",
          )}
      </p>
      <p className="sub">
        {tr("95% Newcombe CI of the difference: ", "IC 95 % de Newcombe de la diferencia: ")}[{pp(c.low)}, {pp(c.high)}]{" "}
        {tr("points.", "puntos.")} {tr("Revenue per user: ", "Ingresos por usuario: ")}
        {money(c.arpuDifference)} [{money(c.arpuLow)}, {money(c.arpuHigh)}].
      </p>
    </div>
  );
}
