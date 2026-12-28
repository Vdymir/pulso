// The words of the verdict of a fix: what was seen, why it is not a stronger one and what is missing.
import type { FixState, FixVerification, FlowKind, PlatformVerdict } from "../../api.ts";
import { counted, date, int, pct } from "../../format.ts";
import type { Urgency } from "../../level.tsx";
import { tr } from "../../locale.ts";

type Settings = FixVerification["settings"];

const STATES: Record<FixState, { label: string; level: Urgency }> = {
  not_observed: { label: tr("Not seen running", "Sin verla en uso"), level: "quiet" },
  insufficient: { label: tr("Not enough data", "Faltan datos"), level: "quiet" },
  improved: { label: tr("Better, not verified", "Mejor, sin verificar"), level: "watch" },
  persists: { label: tr("It still happens", "Sigue ocurriendo"), level: "act" },
  verified: { label: tr("Verified", "Verificada"), level: "ok" },
  regressed: { label: tr("It came back", "Ha vuelto"), level: "act" },
};
/** A newer server may have another state. Then it is only shown by its name. */
export const stateOf = (state: string) =>
  Object.hasOwn(STATES, state) ? STATES[state as FixState] : { label: state, level: "watch" as const };

const errors = (n: number) => counted(n, "error", tr("errors", "errores"));

/** One or two sentences with the figures that decided it. */
export const leadOf = (p: PlatformVerdict): string => {
  const seen = p.errorsWithFix;
  switch (p.state) {
    case "not_observed":
      return tr(
        "Pulso has not seen anyone run code that has this fix, so it cannot say anything about it.",
        "Pulso no ha visto a nadie usar código con esta corrección, así que no puede decir nada de ella.",
      );
    case "insufficient":
      return seen > 0
        ? tr(
            `It already happened with the fix: ${errors(seen)}. There is not enough use yet to say whether it happens less.`,
            `Ya ha ocurrido con la corrección: ${errors(seen)}. Todavía no hay suficiente uso para decir si ocurre menos.`,
          )
        : tr(
            "There are no errors in code with the fix, but that proves nothing yet.",
            "No hay errores en el código con la corrección, pero eso todavía no demuestra nada.",
          );
    case "improved":
      return seen > 0
        ? tr(
            `It clearly happens less than before, but it still happens: ${errors(seen)} with the fix.`,
            `Ocurre claramente menos que antes, pero sigue ocurriendo: ${errors(seen)} con la corrección.`,
          )
        : tr(
            "There are clearly fewer errors than before, but something prevents calling it verified.",
            "Hay claramente menos errores que antes, pero algo impide darla por verificada.",
          );
    case "persists":
      return tr(
        `It goes on with the fix, at half of the earlier rate or more: ${errors(seen)}.`,
        `Continúa con la corrección, a la mitad del ritmo anterior o más: ${errors(seen)}.`,
      );
    case "verified":
      return tr(
        `No errors with the fix, where chance could not explain it. Verified on ${date(p.verifiedAt)}.`,
        `Ningún error con la corrección, y el azar no lo explicaría. Verificada: ${date(p.verifiedAt)}.`,
      );
    case "regressed":
      return tr(
        `It was verified on ${date(p.verifiedAt)}, and it happened again in code with the fix on ${date(p.regressedAt)}.`,
        `Se verificó (${date(p.verifiedAt)}) y ha vuelto a ocurrir en código con la corrección (${date(p.regressedAt)}).`,
      );
    default:
      return "";
  }
};

/** How many errors would have been expected, which is what makes their absence mean something. */
export const expectedText = ({ expected, withFix }: PlatformVerdict): string | null => {
  if (!expected || !withFix) return null;
  const [value, low, high] = [expected.value, expected.low, expected.high].map((n) => int(Math.round(n)));
  return tr(
    `At the earlier rate, those ${int(withFix.days)} days of use would have had about ${value} with the error (${low} to ${high}). They had ${int(withFix.errorDays)}.`,
    `Al ritmo anterior, esos ${int(withFix.days)} días de uso habrían tenido unos ${value} con el error (de ${low} a ${high}). Han tenido ${int(withFix.errorDays)}.`,
  );
};

const REASONS: Record<string, (p: PlatformVerdict, s: Settings) => string> = {
  no_deployment: () =>
    tr(
      "No deployment with the fix is known on this platform. Register the release of the fix commit, or declare which one has it.",
      "No se conoce ningún despliegue con la corrección en esta plataforma. Registra la versión del commit de la corrección o declara cuál la tiene.",
    ),
  cannot_join: () =>
    tr(
      "The deployment is registered without version, build or update, so its telemetry cannot be recognized. Register them, or have the app send its releaseId.",
      "El despliegue está registrado sin versión, compilación ni actualización, así que no se reconoce su telemetría. Regístralas o haz que la app envíe su releaseId.",
    ),
  not_seen: () =>
    tr("It is registered, but nobody was seen running it yet.", "Está registrada, pero todavía no se ha visto a nadie usarla."),
  affected_commit: () =>
    tr(
      "What was declared was built from the affected commit, so it does not have the fix.",
      "Lo que se declaró se compiló con el commit afectado, así que no tiene la corrección.",
    ),
  no_baseline: () =>
    tr(
      "The issue was not seen in the days before the fix, so there is nothing to compare with.",
      "La incidencia no se vio en los días anteriores a la corrección, así que no hay con qué comparar.",
    ),
  baseline_expired: () =>
    tr("Retention already deleted the data from before the fix.", "La retención ya borró los datos anteriores a la corrección."),
  few_people: (p, s) =>
    tr(
      `It takes ${int(s.minUsers)} people before and with the fix. There are ${int(p.before?.people)} and ${int(p.withFix?.people)}.`,
      `Hacen falta ${int(s.minUsers)} personas antes y con la corrección. Hay ${int(p.before?.people)} y ${int(p.withFix?.people)}.`,
    ),
  too_soon: (p) => tr(`The first check is on ${date(p.plan?.nextAt)}.`, `La primera comprobación es: ${date(p.plan?.nextAt)}.`),
  short_window: (_, s) =>
    tr(
      `It takes ${int(s.minHours)} hours with the fix in use.`,
      `Hacen falta ${int(s.minHours)} horas con la corrección en uso.`,
    ),
  little_exposure: (p) =>
    p.neededDays === null
      ? tr("Too few people used it to conclude anything.", "La han usado muy pocas personas para concluir algo.")
      : tr(
          `It takes about ${int(p.neededDays)} days of use without more errors to conclude something. There are ${int(p.withFix?.days)}.`,
          `Hacen falta unos ${int(p.neededDays)} días de uso sin más errores para concluir algo. Hay ${int(p.withFix?.days)}.`,
        ),
  unclear: () =>
    tr(
      "It happens less than half as often, but chance could still explain it.",
      "Ocurre menos de la mitad de veces, pero todavía podría ser casualidad.",
    ),
  period_over: (_, s) =>
    tr(
      `The ${int(s.evaluationDays)} days of checks ended. A longer evaluation, in the thresholds of the release recommendations, reads more days.`,
      `Terminaron los ${int(s.evaluationDays)} días de comprobaciones. Una evaluación más larga, en los umbrales de las recomendaciones de versiones, lee más días.`,
    ),
  still_happens: (p) =>
    tr(
      `There are ${errors(p.errorsWithFix)} in code with the fix.`,
      `Hay ${errors(p.errorsWithFix)} en código con la corrección.`,
    ),
  declared_only: () =>
    tr(
      "Only somebody's word says that this code has the fix. The registry does not have it at the fix commit.",
      "Que este código tiene la corrección solo lo dice alguien. El registro no lo tiene con el commit de la corrección.",
    ),
  general_exposure: () =>
    tr(
      "It is only known who used the app, not who reached the place where the error happened.",
      "Solo se sabe quién usó la app, no quién llegó al lugar donde ocurría el error.",
    ),
  possible_successors: () =>
    tr("New issues look like this one. Check them below.", "Hay incidencias nuevas parecidas a esta. Revísalas más abajo."),
  unknown_errors: () =>
    tr(
      "There are errors since then that do not say enough about their version. They may be from code with the fix.",
      "Hay errores posteriores que no dicen lo suficiente sobre su versión. Podrían ser de código con la corrección.",
    ),
  low_coverage: (_, s) =>
    tr(
      `More than ${pct(1 - s.minCoverage)} of the use does not say which version it was.`,
      `Más del ${pct(1 - s.minCoverage)} del uso no dice de qué versión era.`,
    ),
  also_better_without_fix: () =>
    tr(
      "In the same days it also happens less in the versions without the fix, so something else may have changed.",
      "En esos mismos días también ocurre menos en las versiones sin la corrección, así que pudo cambiar otra cosa.",
    ),
  external_incident: (p) =>
    tr(
      `An incident outside the app coincides: ${p.incidents.map((x) => x.title).join(", ")}.`,
      `Coincide una incidencia externa a la app: ${p.incidents.map((x) => x.title).join(", ")}.`,
    ),
};
export const reasonsOf = (p: PlatformVerdict, settings: Settings): string[] =>
  [...p.reasons, ...p.blockers].map((code) => (Object.hasOwn(REASONS, code) ? REASONS[code]!(p, settings) : code));

export const FLOW_KINDS: Record<FlowKind, string> = {
  screen: tr("Screen", "Pantalla"),
  event: tr("Event", "Evento"),
  operation: tr("Operation", "Operación"),
};
const FLOW_PROBLEMS: Record<string, string> = {
  errors_without_person: tr(
    "The reports of this error do not say whose they are, as crashes that the system reports later.",
    "Los informes de este error no dicen de quién son, como los cierres que el sistema informa después.",
  ),
  few_errors: tr(
    "Too few people had the error to tell what they did before.",
    "Muy pocas personas tuvieron el error como para saber qué hicieron antes.",
  ),
  nothing_in_common: tr(
    "No screen or event comes before nearly all the errors.",
    "Ninguna pantalla ni evento precede a casi todos los errores.",
  ),
  misses_errors: tr(
    "The chosen flow does not come before nearly all the errors.",
    "El flujo elegido no precede a casi todos los errores.",
  ),
};
export const flowText = ({ flow, flowProblem, exposure }: PlatformVerdict): string => {
  const name = flow && `${FLOW_KINDS[flow.kind] ?? flow.kind} “${flow.name}”`;
  if (exposure === "flow" && flow)
    return tr(
      `${name}, ${flow.source === "chosen" ? "chosen by your team" : "found by Pulso"}. It comes before ${pct(flow.precedes)} of the earlier errors.`,
      `${name}, ${flow.source === "chosen" ? "elegido por tu equipo" : "encontrado por Pulso"}. Precede al ${pct(flow.precedes)} de los errores anteriores.`,
    );
  const problem = flowProblem === null ? "" : (FLOW_PROBLEMS[flowProblem] ?? flowProblem);
  return [tr("Not measured.", "Sin medir."), name && `${name}.`, problem].filter(Boolean).join(" ");
};

export const CODE_KINDS = {
  fix: tr("Has the fix", "Tiene la corrección"),
  declared: tr("Declared, not verified", "Declarada, sin verificar"),
  before: tr("From before the fix", "Anterior a la corrección"),
  later: tr("Later, not known to have it", "Posterior, no se sabe si la tiene"),
  unknown: tr("Unknown", "Desconocida"),
};
export const MATCHES = {
  type: tr("same type", "mismo tipo"),
  message: tr("same message", "mismo mensaje"),
  location: tr("same place", "mismo lugar"),
};
