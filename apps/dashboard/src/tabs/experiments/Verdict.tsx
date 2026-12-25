// The verdict of an experiment and the reasons behind it.
import type { ExperimentResults, GuardrailResult, VerdictReason } from "../../api.ts";
import { date, int, money, pct } from "../../format.ts";
import { decimal, tr } from "../../locale.ts";
import { comparedArms, dollars, Effect, points } from "./intervals.tsx";

const VERDICT_LABEL: Record<ExperimentResults["verdict"]["state"], string> = {
  collecting: tr("Collecting data", "Recogiendo datos"),
  srm: tr("Traffic split mismatch", "Reparto de tráfico descuadrado"),
  inconclusive: tr("No clear difference", "Sin diferencia clara"),
  better: tr("A variant converts better", "Una variante convierte mejor"),
  worse: tr("The variants convert worse", "Las variantes convierten peor"),
};

/** Short status next to the verdict title. */
const VERDICT_BADGE: Record<ExperimentResults["verdict"]["state"], string> = {
  collecting: tr("Not yet", "Aún no"),
  srm: tr("Check setup", "Revisar configuración"),
  inconclusive: tr("Inconclusive", "No concluyente"),
  better: tr("Winner", "Ganadora"),
  worse: tr("Worse", "Peor"),
};

/** One plain-language sentence for the verdict. */
export const verdictText = (r: ExperimentResults) => {
  const { state, winner } = r.verdict;
  const control = r.experiment.control;
  switch (state) {
    case "collecting":
      return tr(
        `Still collecting data. Pulso does not call a result until every variant has at least ${r.run.minUsersPerArm} exposed users, the run has lasted ${r.run.minDays} days and its planned end has passed.`,
        `Todavía se están recogiendo datos. Pulso no da un resultado hasta que cada variante tiene al menos ${r.run.minUsersPerArm} usuarios expuestos, la ejecución dura ${r.run.minDays} días y ha pasado su fin previsto.`,
      );
    case "srm":
      return tr(
        "Exposed users do not follow the expected split, so assignment or exposure tracking is broken somewhere. Conversion numbers cannot be trusted until you find the cause and start a new run.",
        "Los usuarios expuestos no siguen el reparto esperado, así que la asignación o el registro de exposiciones falla en algún punto. Las conversiones no son fiables hasta que encuentres la causa y empieces una nueva ejecución.",
      );
    case "inconclusive":
      return tr(
        `No variant differs clearly from ${control}: every 95% interval of the difference includes zero. Any real difference is smaller than this run can detect.`,
        `Ninguna variante se distingue claramente de ${control}: todos los intervalos del 95 % de la diferencia incluyen el cero. Si hay una diferencia real, es menor de lo que esta ejecución puede detectar.`,
      );
    case "better":
      return tr(
        `${winner ?? ""} converts better than ${control}: the 95% interval of the difference is entirely above zero.`,
        `${winner ?? ""} convierte mejor que ${control}: el intervalo del 95 % de la diferencia está entero por encima de cero.`,
      );
    case "worse":
      return tr(
        `No variant beats ${control}, and at least one converts worse: its 95% interval is entirely below zero.`,
        `Ninguna variante supera a ${control} y al menos una convierte peor: su intervalo del 95 % está entero por debajo de cero.`,
      );
  }
};

const reasonText = (reason: VerdictReason, r: ExperimentResults) => {
  switch (reason) {
    case "not_started":
      return tr(
        "The experiment has not started: set it to running or give it a planned start.",
        "El experimento no ha empezado: ponlo en curso o indica un inicio previsto.",
      );
    case "few_users": {
      const few = r.srm.variants.filter((v) => v.users < r.run.minUsersPerArm).map((v) => `${v.variant} (${int(v.users)})`);
      return tr(
        `Fewer than ${r.run.minUsersPerArm} exposed users in: ${few.join(", ")}.`,
        `Menos de ${r.run.minUsersPerArm} usuarios expuestos en: ${few.join(", ")}.`,
      );
    }
    case "too_short":
      return tr(
        `The run has lasted ${decimal(r.run.elapsedDays, 1)} of at least ${r.run.minDays} days, so it may miss weekly patterns.`,
        `La ejecución dura ${decimal(r.run.elapsedDays, 1)} de al menos ${r.run.minDays} días, así que puede no recoger los patrones semanales.`,
      );
    case "before_planned_end":
      return tr(
        `The planned end (${date(r.experiment.end)}) has not passed yet.`,
        `Aún no ha pasado el fin previsto (${date(r.experiment.end)}).`,
      );
    case "srm":
      return tr(
        `Split check failed: p = ${r.srm.pValue?.toExponential(2) ?? "—"}, below ${r.srm.threshold}.`,
        `Falla la comprobación del reparto: p = ${r.srm.pValue?.toExponential(2) ?? "—"}, menor que ${r.srm.threshold}.`,
      );
    case "srm_unchecked":
      return tr(
        "Too few exposed users to check the traffic split yet.",
        "Aún hay muy pocos usuarios expuestos para comprobar el reparto.",
      );
    case "unexpected_variants":
      return tr(
        `Some exposures have values that are not variants of this experiment: ${r.srm.unexpected.map((u) => `${u.variant} (${int(u.users)})`).join(", ")}. They are left out of the split check.`,
        `Algunas exposiciones tienen valores que no son variantes de este experimento: ${r.srm.unexpected.map((u) => `${u.variant} (${int(u.users)})`).join(", ")}. Quedan fuera de la comprobación del reparto.`,
      );
    case "guardrail":
      return tr(
        `Significantly worse on a guardrail: ${guardrailAlerts(r)}. Check it before shipping the variant, whatever the conversion says.`,
        `Significativamente peor en una métrica de protección: ${guardrailAlerts(r)}. Revísalo antes de publicar la variante, diga lo que diga la conversión.`,
      );
    case "stopped_early":
      return tr(
        "It was stopped before its planned end. Early stops overstate differences more often, so read the result with care.",
        "Se detuvo antes del fin previsto. Las paradas tempranas exageran las diferencias con más frecuencia, así que interpreta el resultado con cautela.",
      );
  }
};

export const guardrailLabel = (g: Pick<GuardrailResult, "type" | "name">) =>
  g.type === "crashes"
    ? tr("Crash rate", "Tasa de cierres")
    : g.type === "errors"
      ? tr("Non-fatal error rate", "Tasa de errores no fatales")
      : g.type === "refunds"
        ? tr("Refund rate", "Tasa de reembolsos")
        : tr(`Latency p75 of ${g.name ?? ""}`, `Latencia p75 de ${g.name ?? ""}`);

/** "v2 (Crash rate), v3 (Refund rate)" for the guardrail reason. */
export const guardrailAlerts = (r: ExperimentResults) =>
  r.guardrails.flatMap((g) => g.worse.map((v) => `${v} (${guardrailLabel(g)})`)).join(", ");

const hasRevenue = (r: ExperimentResults) => r.arms.some((a) => a.revenue !== 0);

/**
 * The result in one or two short sentences, never more than the intervals support: conversion first, then what is known
 * about revenue. A winner that got worse on a guardrail says so in the same breath.
 */
export const callText = (r: ExperimentResults): string => {
  const { state, winner, variants } = r.verdict;
  const control = r.experiment.control;
  const arms = comparedArms(r.arms);
  const about = state === "better" ? arms.find((a) => a.variant === winner) : arms.length === 1 ? arms[0] : undefined;
  const revenue = () => {
    if (!about || !hasRevenue(r)) return "";
    const { arpuLow, arpuHigh } = about.vsControl;
    const name = about.variant;
    if (state === "better")
      return arpuLow > 0
        ? tr(" It earns more per user too.", " También ingresa más por usuario.")
        : arpuHigh < 0
          ? tr(" But it earns less per user.", " Pero ingresa menos por usuario.")
          : tr(" Whether it earns more is still unclear.", " Aún no está claro si ingresa más.");
    return arpuLow > 0
      ? tr(` ${name} earns more per user.`, ` ${name} ingresa más por usuario.`)
      : arpuHigh < 0
        ? tr(` ${name} earns less per user.`, ` ${name} ingresa menos por usuario.`)
        : "";
  };
  switch (state) {
    case "collecting":
      return tr("It is too early to call.", "Aún es pronto para dar un resultado.");
    case "srm":
      return tr("This run has no result: the traffic split is off.", "Esta ejecución no tiene resultado: el reparto falla.");
    case "inconclusive":
      return tr("No clear difference in conversion.", "Sin diferencia clara en la conversión.") + revenue();
    case "worse": {
      const worse = arms.filter((a) => variants[a.variant] === "worse").map((a) => a.variant);
      return (
        (worse.length > 0
          ? tr(`Worse than ${control}: ${worse.join(", ")}.`, `Peor que ${control}: ${worse.join(", ")}.`)
          : tr(`No variant beats ${control}.`, `Ninguna variante supera a ${control}.`)) + revenue()
      );
    }
    case "better": {
      const harmed = r.guardrails.filter((g) => winner !== null && g.worse.includes(winner)).map(guardrailLabel);
      return (
        (harmed.length > 0
          ? tr(
              `${winner ?? ""} converts better, but got worse on: ${harmed.join(", ")}.`,
              `${winner ?? ""} convierte mejor, pero empeora en: ${harmed.join(", ")}.`,
            )
          : tr(`${winner ?? ""} converts better.`, `${winner ?? ""} convierte mejor.`)) + revenue()
      );
    }
  }
};

export const Verdict = ({ r, decided }: { r: ExperimentResults; decided: boolean }) => {
  const arms = comparedArms(r.arms);
  const control = r.arms.find((a) => a.isControl);
  const reasons = r.verdict.reasons.filter((x) => x !== "srm");
  return (
    <section className="sec" data-testid="verdict" aria-live="polite">
      <h2 className="experiment-call">{callText(r)}</h2>
      {r.verdict.state !== "srm" && arms.length > 0 && (
        <div className="experiment-effects">
          <Effect
            title={
              <>
                {tr("Users who reach", "Usuarios que llegan a")} <code>{r.experiment.goal}</code>
              </>
            }
            arms={arms}
            decided={decided}
            bounds={(c) => ({ low: c.low, high: c.high, point: c.difference })}
            format={(n, long) => (long ? tr(`${points(n)} points`, `${points(n)} puntos`) : points(n))}
            detail={(a) =>
              tr(
                `${pct(control?.rate)} on ${a.vsControl.control}, ${pct(a.rate)} on ${a.variant}.`,
                `${pct(control?.rate)} en ${a.vsControl.control}, ${pct(a.rate)} en ${a.variant}.`,
              )
            }
          />
          {hasRevenue(r) ? (
            <Effect
              title={tr("Revenue per user", "Ingresos por usuario")}
              arms={arms}
              decided={decided}
              bounds={(c) => ({ low: c.arpuLow, high: c.arpuHigh, point: c.arpuDifference })}
              format={(n) => dollars(n)}
              detail={(a) =>
                tr(
                  `${money(control?.arpu)} on ${a.vsControl.control}, ${money(a.arpu)} on ${a.variant}.`,
                  `${money(control?.arpu)} en ${a.vsControl.control}, ${money(a.arpu)} en ${a.variant}.`,
                )
              }
            />
          ) : (
            <div>
              <h3>{tr("Revenue per user", "Ingresos por usuario")}</h3>
              <p className="sub">
                {tr("No production revenue in this run yet.", "Esta ejecución aún no tiene ingresos de producción.")}
              </p>
            </div>
          )}
        </div>
      )}
      <div className="experiment-why">
        <p>
          <strong>{VERDICT_LABEL[r.verdict.state]}</strong> <span className="tag">{VERDICT_BADGE[r.verdict.state]}</span>
        </p>
        <p>{verdictText(r)}</p>
        {reasons.length > 0 && (
          <ul>
            {reasons.map((reason) => (
              <li key={reason}>{reasonText(reason, r)}</li>
            ))}
          </ul>
        )}
        <p className="sub">
          {r.run.start === null
            ? tr("Not started.", "Sin empezar.")
            : r.run.end !== null
              ? tr(
                  `Run from ${date(r.run.start)} to ${date(r.run.end)}, ${decimal(r.run.elapsedDays, 1)} days.`,
                  `Ejecución desde ${date(r.run.start)} hasta ${date(r.run.end)}, ${decimal(r.run.elapsedDays, 1)} días.`,
                )
              : tr(
                  `Run from ${date(r.run.start)}, ${decimal(r.run.elapsedDays, 1)} days.`,
                  `Ejecución desde ${date(r.run.start)}, ${decimal(r.run.elapsedDays, 1)} días.`,
                )}
        </p>
      </div>
    </section>
  );
};
