// Results of an experiment: the split between variants, conversions and revenue.
import type { ExperimentArm, ExperimentResults } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { CsvButton, ratioHeader, usdHeader } from "../../CsvButton.tsx";
import { type DayRange, isoDay } from "../../csv.ts";
import { Definitions } from "../../definitions.tsx";
import { int, money, pct } from "../../format.ts";
import { decimal, tr } from "../../locale.ts";
import { Section } from "../../section.tsx";
import { pp } from "./common.tsx";
import { Guardrails, VariantName } from "./Guardrails.tsx";
import { Verdict } from "./Verdict.tsx";

const splitStats = (r: ExperimentResults) =>
  r.srm.checked
    ? `χ² = ${decimal(r.srm.chiSquare ?? 0, 2)}, p = ${r.srm.pValue !== null && r.srm.pValue < 0.0001 ? r.srm.pValue.toExponential(2) : decimal(r.srm.pValue ?? 1, 4)}`
    : tr("not checked yet", "aún sin comprobar");

const SplitTable = ({ r }: { r: ExperimentResults }) => (
  <>
    <h3>
      {tr("Expected vs. observed split", "Reparto esperado frente a observado")}{" "}
      <span className="muted small experiment-plain">{splitStats(r)}</span>
    </h3>
    <DataTable
      rows={r.srm.variants}
      columns={[
        { key: "variant", label: tr("Variant", "Variante"), render: (v) => v.variant },
        { key: "expected", label: tr("Expected share", "Proporción esperada"), num: true, render: (v) => pct(v.expectedShare) },
        { key: "observed", label: tr("Observed share", "Proporción observada"), num: true, render: (v) => pct(v.observedShare) },
        {
          key: "expectedUsers",
          label: tr("Expected users", "Usuarios esperados"),
          num: true,
          render: (v) => int(Math.round(v.expectedUsers)),
        },
        { key: "users", label: tr("Exposed users", "Usuarios expuestos"), num: true, render: (v) => int(v.users) },
      ]}
    />
  </>
);

/** A split that is off breaks every other figure, so it comes before them. */
const SplitNotice = ({ r }: { r: ExperimentResults }) => (
  <div className="notice experiment-split" data-testid="split-check">
    <p role="alert">
      <strong>{tr("Sample ratio mismatch. ", "Descuadre del reparto. ")}</strong>
      {tr(
        `A split this far from the expected weights happens by chance less than ${decimal(r.srm.threshold * 100, 1)}% of the time. Check the flag rules and rollout, where the exposure is recorded, and whether a variant crashes or loads slower before the exposure is sent.`,
        `Un reparto tan alejado de los pesos esperados ocurre por azar menos del ${decimal(r.srm.threshold * 100, 1)} % de las veces. Revisa las reglas y el reparto del flag, dónde se registra la exposición y si una variante falla o tarda más en cargar antes de enviarla.`,
      )}
    </p>
    <SplitTable r={r} />
  </div>
);

const SplitNote = ({ r }: { r: ExperimentResults }) => {
  const shares = r.srm.variants.map((v) => decimal(v.observedShare * 100, 1)).join(" / ");
  return (
    <span data-testid="split-check">
      {r.srm.checked
        ? tr(
            `Traffic split ${shares}, as expected (p = ${decimal(r.srm.pValue ?? 1, 2)})`,
            `Reparto del tráfico ${shares}, como se esperaba (p = ${decimal(r.srm.pValue ?? 1, 2)})`,
          )
        : tr("Too few users to check the traffic split", "Muy pocos usuarios para comprobar el reparto del tráfico")}
    </span>
  );
};

export const ResultsView = ({ r }: { r: ExperimentResults }) => {
  const decided = r.verdict.state !== "collecting" && r.verdict.state !== "srm";
  const range: DayRange | undefined =
    r.run.start === null
      ? undefined
      : { from: isoDay(r.run.start), to: isoDay(Math.min(r.run.end ?? r.run.computedAt, r.run.computedAt)) };
  const armColumns: Column<ExperimentArm>[] = [
    {
      key: "variant",
      label: tr("Variant", "Variante"),
      render: (a) => `${a.variant}${a.isControl ? ` (${tr("control", "control")})` : ""}`,
      value: (a) => a.variant,
      extra: [{ label: tr("Control", "Control"), value: (a) => a.isControl ?? false }],
    },
    {
      key: "converted",
      label: tr("Converted / exposed", "Convertidos / expuestos"),
      num: true,
      render: (a) => `${int(a.converted)} / ${int(a.users)}`,
      csvLabel: tr("Converted", "Convertidos"),
      value: (a) => a.converted,
      extra: [{ label: tr("Exposed", "Expuestos"), value: (a) => a.users }],
    },
    {
      key: "rate",
      label: tr("Conversion (95% CI)", "Conversión (IC 95 %)"),
      num: true,
      render: (a) => `${pct(a.rate)} [${pct(a.low)}, ${pct(a.high)}]`,
      csvLabel: ratioHeader(tr("Conversion", "Conversión")),
      value: (a) => a.rate,
      extra: [
        { label: ratioHeader(tr("Conversion CI 95% low", "Conversión IC 95 % inferior")), value: (a) => a.low },
        { label: ratioHeader(tr("Conversion CI 95% high", "Conversión IC 95 % superior")), value: (a) => a.high },
      ],
    },
    {
      key: "difference",
      label: tr("Difference vs. control (pp, 95% CI)", "Diferencia frente al control (pp, IC 95 %)"),
      num: true,
      render: (a) => (a.vsControl ? `${pp(a.vsControl.difference)} [${pp(a.vsControl.low)}, ${pp(a.vsControl.high)}]` : "—"),
      csvLabel: ratioHeader(tr("Difference vs. control", "Diferencia frente al control")),
      value: (a) => a.vsControl?.difference,
      extra: [
        { label: ratioHeader(tr("Difference CI 95% low", "Diferencia IC 95 % inferior")), value: (a) => a.vsControl?.low },
        { label: ratioHeader(tr("Difference CI 95% high", "Diferencia IC 95 % superior")), value: (a) => a.vsControl?.high },
      ],
    },
    {
      key: "arpu",
      label: tr("Revenue per user", "Ingresos por usuario"),
      num: true,
      render: (a) => money(a.arpu),
      csvLabel: usdHeader(tr("Revenue per user", "Ingresos por usuario")),
      value: (a) => a.arpu,
    },
    ...(decided
      ? [
          {
            key: "verdict",
            label: tr("Verdict", "Veredicto"),
            render: (a: ExperimentArm) => {
              const v = r.verdict.variants[a.variant];
              return v === "better"
                ? tr("better", "mejor")
                : v === "worse"
                  ? tr("worse", "peor")
                  : v
                    ? tr("unclear", "no clara")
                    : "—";
            },
            value: (a: ExperimentArm) => {
              const v = r.verdict.variants[a.variant];
              return v === "better"
                ? tr("better", "mejor")
                : v === "worse"
                  ? tr("worse", "peor")
                  : v
                    ? tr("unclear", "no clara")
                    : null;
            },
          },
        ]
      : []),
  ];

  const expected = new Map(r.srm.variants.map((v) => [v.variant, v.expectedUsers]));
  const crossovers = r.arms.reduce((sum, a) => sum + (a.crossovers ?? 0), 0);
  const verdictColumn = armColumns.filter((c) => c.key === "verdict");
  const columns: Column<ExperimentArm>[] = [
    {
      key: "variant",
      label: tr("Variant", "Variante"),
      render: (a) => <VariantName name={a.variant} control={a.isControl ?? false} />,
    },
    { key: "users", label: tr("Users", "Usuarios"), num: true, render: (a) => int(a.users) },
    {
      key: "expected",
      label: tr("Expected", "Esperados"),
      num: true,
      render: (a) => (expected.has(a.variant) ? int(Math.round(expected.get(a.variant) ?? 0)) : "—"),
    },
    { key: "converted", label: tr("Converted", "Convertidos"), num: true, render: (a) => int(a.converted) },
    { key: "rate", label: tr("Rate", "Tasa"), num: true, render: (a) => pct(a.rate) },
    {
      key: "interval",
      label: tr("95% interval", "Intervalo del 95 %"),
      num: true,
      render: (a) => tr(`${pct(a.low)} to ${pct(a.high)}`, `de ${pct(a.low)} a ${pct(a.high)}`),
    },
    { key: "arpu", label: tr("Revenue per user", "Ingresos por usuario"), num: true, render: (a) => money(a.arpu) },
    ...verdictColumn,
  ];
  const title = tr("Conversion by variant", "Conversión por variante");
  return (
    <>
      {r.srm.mismatch && <SplitNotice r={r} />}
      <Verdict r={r} decided={decided} />
      <div data-testid="variants">
        <Section
          title={tr("Variants", "Variantes")}
          note={r.srm.mismatch ? undefined : <SplitNote r={r} />}
          tools={
            <CsvButton report={`experiment-${r.experiment.key}`} title={title} columns={armColumns} rows={r.arms} range={range} />
          }
        >
          <DataTable rows={r.arms} columns={columns} />
          {crossovers > 0 && (
            <p className="muted small experiment-foot">
              {int(crossovers)}{" "}
              {tr(
                "users later saw another variant. They stay in their first variant.",
                "usuarios vieron después otra variante. Se quedan en la primera.",
              )}
            </p>
          )}
          <details className="experiment-exact">
            <summary>{tr("Exact figures", "Cifras exactas")}</summary>
            <DataTable rows={r.arms} columns={armColumns.filter((c) => c.key !== "verdict")} />
            {!r.srm.mismatch && <SplitTable r={r} />}
          </details>
        </Section>
      </div>
      <Guardrails r={r} range={range} />
      <Definitions
        inline
        metrics={[
          "experimentConversion",
          "experimentDifference",
          "experimentSrm",
          "experimentVerdict",
          ...(r.guardrails.length > 0 ? (["experimentGuardrails"] as const) : []),
        ]}
      >
        <p>
          {tr(
            "Points and pp are percentage points. Intervals assume random assignment and a fixed horizon, with no correction for several variants.",
            "Los puntos y pp son puntos porcentuales. Los intervalos suponen asignación aleatoria y horizonte fijo, sin corrección por varias variantes.",
          )}
        </p>
      </Definitions>
    </>
  );
};
