// Guardrail metrics: what an experiment must not make worse.
import type { ExperimentResults, GuardrailResult, GuardrailVariant } from "../../api.ts";
import { type Column, DataTable, TableViewport } from "../../charts.tsx";
import { CsvButton, ratioHeader } from "../../CsvButton.tsx";
import type { DayRange } from "../../csv.ts";
import { int, pct } from "../../format.ts";
import { LevelIcon } from "../../level.tsx";
import { decimal, tr } from "../../locale.ts";
import { Section } from "../../section.tsx";
import { pp } from "./common.tsx";
import { Interval, intervalScale, intervalTone, points } from "./intervals.tsx";
import { guardrailAlerts, guardrailLabel } from "./Verdict.tsx";

const rateText = (v: { count: number; n: number; rate: number | null; low: number | null; high: number | null }) =>
  v.rate === null ? "—" : `${pct(v.rate)} [${pct(v.low ?? 0)}, ${pct(v.high ?? 0)}] · ${int(v.count)} / ${int(v.n)}`;

/** The name of a variant, saying which one is the control unless its name already does. */
export const VariantName = ({ name, control }: { name: string; control: boolean }) => (
  <>
    <strong>{name}</strong>
    {control && name !== "control" && <span className="muted"> {tr("control", "control")}</span>}
  </>
);

/** Every figure of a guardrail, for its table and its download. */
const guardrailColumns = (g: GuardrailResult): Column<GuardrailVariant>[] => {
  const latency = g.type === "latency";
  const unit =
    g.unit === "payers"
      ? tr("refunded payers / payers", "pagadores reembolsados / pagadores")
      : latency
        ? tr("slow users / measured users", "usuarios lentos / usuarios medidos")
        : tr("users / exposed users", "usuarios / usuarios expuestos");
  return [
    {
      key: "variant",
      label: tr("Variant", "Variante"),
      render: (v) => `${v.variant}${v.isControl ? ` (${tr("control", "control")})` : ""}`,
      value: (v) => v.variant,
      extra: [{ label: tr("Control", "Control"), value: (v) => v.isControl }],
    },
    ...(latency
      ? [
          {
            key: "p75",
            label: "p75",
            num: true,
            render: (v: GuardrailVariant) => (v.p75 == null ? "—" : `${decimal(v.p75, 0)} ms`),
            csvLabel: "p75 (ms)",
            value: (v: GuardrailVariant) => v.p75,
          },
          {
            key: "p75d",
            label: tr("p75 vs. control", "p75 frente al control"),
            num: true,
            render: (v: GuardrailVariant) =>
              v.p75Difference == null ? "—" : `${v.p75Difference > 0 ? "+" : ""}${decimal(v.p75Difference, 0)} ms`,
            csvLabel: `${tr("p75 vs. control", "p75 frente al control")} (ms)`,
            value: (v: GuardrailVariant) => v.p75Difference,
          },
        ]
      : []),
    {
      key: "rate",
      label: `${tr("Rate", "Tasa")} (${unit})`,
      num: true,
      render: (v) => rateText(v),
      csvLabel: ratioHeader(`${tr("Rate", "Tasa")} (${unit})`),
      value: (v) => v.rate,
      extra: [
        { label: tr("Count", "Veces"), value: (v) => v.count },
        { label: tr("Out of", "De un total de"), value: (v) => v.n },
        { label: ratioHeader(tr("CI 95% low", "IC 95 % inferior")), value: (v) => v.low },
        { label: ratioHeader(tr("CI 95% high", "IC 95 % superior")), value: (v) => v.high },
      ],
    },
    {
      key: "difference",
      label: tr("Difference vs. control (pp, 95% CI)", "Diferencia frente al control (pp, IC 95 %)"),
      num: true,
      render: (v) => (v.vsControl ? `${pp(v.vsControl.difference)} [${pp(v.vsControl.low)}, ${pp(v.vsControl.high)}]` : "—"),
      csvLabel: ratioHeader(tr("Difference vs. control", "Diferencia frente al control")),
      value: (v) => v.vsControl?.difference,
      extra: [
        { label: ratioHeader(tr("Difference CI 95% low", "Diferencia IC 95 % inferior")), value: (v) => v.vsControl?.low },
        { label: ratioHeader(tr("Difference CI 95% high", "Diferencia IC 95 % superior")), value: (v) => v.vsControl?.high },
      ],
    },
    ...(g.type === "crashes"
      ? [
          {
            key: "sessions",
            label: tr("Crashed sessions", "Sesiones con cierre"),
            num: true,
            render: (v: GuardrailVariant) =>
              v.sessionRate == null ? "—" : `${pct(v.sessionRate)} · ${int(v.crashedSessions)} / ${int(v.sessions)}`,
            csvLabel: ratioHeader(tr("Crashed sessions", "Sesiones con cierre")),
            value: (v: GuardrailVariant) => v.sessionRate,
            extra: [
              {
                label: tr("Crashed sessions", "Sesiones con cierre"),
                value: (v: GuardrailVariant) => v.crashedSessions,
              },
              { label: tr("Sessions", "Sesiones"), value: (v: GuardrailVariant) => v.sessions },
            ],
          },
        ]
      : []),
    {
      key: "flag",
      label: tr("Guardrail", "Protección"),
      render: (v) =>
        v.isControl
          ? "—"
          : v.worse
            ? tr("worse", "peor")
            : v.vsControl?.lowSample
              ? tr("low sample", "muestra baja")
              : tr("ok", "bien"),
      value: (v) =>
        v.isControl
          ? null
          : v.worse
            ? tr("worse", "peor")
            : v.vsControl?.lowSample
              ? tr("low sample", "muestra baja")
              : tr("ok", "bien"),
    },
  ];
};

const GuardrailOutcome = ({ v }: { v: GuardrailVariant }) => {
  if (!v.vsControl) return "—";
  const tone = v.worse ? "bad" : intervalTone(v.vsControl, "down");
  return (
    <>
      {tone === "bad" ? (
        <span className="status act">
          <LevelIcon level="act" size={12} />
          {tr("Worse", "Peor")}
        </span>
      ) : tone === "good" ? (
        tr("Better", "Mejor")
      ) : (
        tr("No clear change", "Sin cambio claro")
      )}
      {v.vsControl.lowSample && <span className="explore-detail">{tr("Small sample", "Muestra pequeña")}</span>}
    </>
  );
};

/** The figure of one variant, with its p75 under it when the guardrail is about latency. */
const GuardrailFigure = ({ v }: { v: GuardrailVariant | undefined }) => (
  <>
    {pct(v?.rate)}
    {typeof v?.p75 === "number" && <span className="explore-detail">{`p75 ${int(Math.round(v.p75))} ms`}</span>}
  </>
);

/** One guardrail: a line per variant, then today's exact figures behind a disclosure. */
const GuardrailRows = ({
  g,
  scale,
  labels,
  range,
}: {
  g: GuardrailResult;
  scale: [number, number];
  labels: { control: string; variant: string; interval: string; result: string };
  range?: DayRange;
}) => {
  const control = g.variants.find((v) => v.isControl);
  const others = g.variants.filter((v) => !v.isControl);
  const several = others.length > 1;
  const id = `guardrail-${g.type}${g.name ? `-${g.name}` : ""}`;
  const columns = guardrailColumns(g);
  return (
    <tbody data-testid={id} role="rowgroup">
      {others.map((v, i) => (
        <tr key={v.variant} role="row" className={i > 0 ? "continued" : undefined}>
          <td role="cell">
            {i === 0 && (
              <>
                <strong>{guardrailLabel(g)}</strong>
                {g.type === "latency" && (
                  <span className="explore-detail">
                    {tr(
                      `Share of users slower than ${int(Math.round(g.threshold ?? 0))} ms`,
                      `Usuarios más lentos que ${int(Math.round(g.threshold ?? 0))} ms`,
                    )}
                  </span>
                )}
              </>
            )}
          </td>
          <td role="cell" className="num" data-label={i === 0 ? labels.control : undefined}>
            {i === 0 && <GuardrailFigure v={control} />}
          </td>
          <td role="cell" className="num" data-label={several ? v.variant : labels.variant}>
            {several && <span className="experiment-wide">{v.variant} </span>}
            <GuardrailFigure v={v} />
          </td>
          <td role="cell" className="wide" data-label={labels.interval}>
            {v.vsControl ? (
              <Interval
                {...v.vsControl}
                point={v.vsControl.difference}
                scale={scale}
                tone={v.worse ? "bad" : intervalTone(v.vsControl, "down")}
                format={points}
              />
            ) : (
              "—"
            )}
          </td>
          <td role="cell" data-label={labels.result}>
            <GuardrailOutcome v={v} />
          </td>
        </tr>
      ))}
      <tr role="row" className="exact">
        <td role="cell" colSpan={5}>
          <details>
            <summary>{tr("Exact figures", "Cifras exactas")}</summary>
            <div className="tools">
              <CsvButton report={id} title={guardrailLabel(g)} columns={columns} rows={g.variants} range={range} />
            </div>
            {g.worse.length > 0 && (
              <p>{tr(`Significantly worse: ${g.worse.join(", ")}`, `Significativamente peor: ${g.worse.join(", ")}`)}</p>
            )}
            <DataTable rows={g.variants} columns={columns} />
          </details>
        </td>
      </tr>
    </tbody>
  );
};

export const Guardrails = ({ r, range }: { r: ExperimentResults; range?: DayRange }) => {
  if (r.guardrails.length === 0) return null;
  const compared = r.guardrails.flatMap((g) => g.variants.flatMap((v) => (v.vsControl ? [v.vsControl] : [])));
  const names = r.experiment.variants.map((v) => v.name).filter((name) => name !== r.experiment.control);
  const labels = {
    control: tr("Control", "Control"),
    variant: names.length === 1 ? (names[0] as string) : tr("Variant", "Variante"),
    interval: tr("Difference in points, 95% interval", "Diferencia en puntos, intervalo del 95 %"),
    result: tr("Result", "Resultado"),
  };
  const worse = guardrailAlerts(r);
  return (
    <Section
      title={tr("Guardrails", "Métricas de protección")}
      note={
        r.srm.mismatch
          ? tr("Not reliable while the traffic split is off", "Poco fiables mientras falle el reparto del tráfico")
          : worse
            ? tr(`Clearly worse: ${worse}`, `Claramente peor: ${worse}`)
            : tr("None got clearly worse", "Ninguna ha empeorado con claridad")
      }
    >
      <TableViewport>
        <table className="stack experiment-guardrails" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">
                {tr("Must not get worse", "No debe empeorar")}
              </th>
              <th role="columnheader" scope="col" className="num">
                {labels.control}
              </th>
              <th role="columnheader" scope="col" className="num">
                {labels.variant}
              </th>
              <th role="columnheader" scope="col" className="wide">
                {labels.interval}
              </th>
              <th role="columnheader" scope="col">
                {labels.result}
              </th>
            </tr>
          </thead>
          {r.guardrails.map((g) => (
            <GuardrailRows
              key={`${g.type}:${g.name ?? ""}`}
              g={g}
              scale={intervalScale(compared)}
              labels={labels}
              range={range}
            />
          ))}
        </table>
      </TableViewport>
      <p className="muted small experiment-foot">
        {tr(
          "Counted from each user's first exposure until the run end or their conversion window. Guardrails are flagged as soon as they are significantly worse, before the verdict is mature, so a flag early in the run is a reason to look, not proof.",
          "Se cuentan desde la primera exposición de cada usuario hasta el fin de la ejecución o su ventana de conversión. Las métricas de protección se marcan en cuanto son significativamente peores, antes de que el veredicto sea firme, así que una marca al principio es un motivo para revisar, no una prueba.",
        )}
      </p>
    </Section>
  );
};
