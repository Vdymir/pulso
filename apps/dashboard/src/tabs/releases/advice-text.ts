// The words of a release recommendation: what to do, why, and what keeps it from saying more.
import type {
  ComparisonReason,
  MetricEvidence,
  MetricLimit,
  MetricVerdict,
  RecommendationMetric,
  RecommendationSettings,
  ReleaseAction,
  ReleaseRecommendation,
} from "../../api.ts";
import { int, pct } from "../../format.ts";
import type { Urgency } from "../../level.tsx";
import { decimal, tr } from "../../locale.ts";
import { reasonText } from "./lines.ts";

export const ACTIONS: Record<ReleaseAction, { label: string; level: Urgency; text: string }> = {
  continue: {
    label: tr("Continue", "Continuar"),
    level: "ok",
    text: tr(
      "The metrics that must be proven are within their margins, and nothing else got worse.",
      "Las métricas que deben demostrarse están dentro de su margen y ninguna otra empeoró.",
    ),
  },
  observe: {
    label: tr("Observe", "Observar"),
    level: "quiet",
    text: tr(
      "Nothing got worse so far, but the data does not prove that it is fine.",
      "Nada ha empeorado por ahora, pero los datos no demuestran que esté bien.",
    ),
  },
  investigate: {
    label: tr("Investigate", "Investigar"),
    level: "watch",
    text: tr(
      "Something looks worse. Find out why before offering it to more people.",
      "Algo parece peor. Averigua por qué antes de ofrecerla a más personas.",
    ),
  },
  pause: {
    label: tr("Pause", "Pausar"),
    level: "act",
    text: tr(
      "Something got worse by more than its margin. Pause the rollout while you find out why.",
      "Algo empeoró más que su margen. Pausa la distribución mientras averiguas por qué.",
    ),
  },
  consider_rollback: {
    label: tr("Consider a rollback", "Considerar volver atrás"),
    level: "act",
    text: tr(
      "Something serious got worse by more than its margin, and there is a verified update to go back to.",
      "Algo grave empeoró más que su margen y hay una actualización verificada a la que volver.",
    ),
  },
};
/** A newer server may recommend something else. Then it is only shown by its name. */
export const actionOf = (action: string) =>
  Object.hasOwn(ACTIONS, action) ? ACTIONS[action as ReleaseAction] : { label: action, level: "watch" as const, text: "" };

export const METRIC_NAMES: Record<RecommendationMetric, string> = {
  crashes: tr("People with a crash", "Personas con un cierre"),
  errors: tr("People with another error", "Personas con otro error"),
  startup: tr("App start", "Arranque de la app"),
  screens: tr("Screen loads", "Carga de pantallas"),
  http: tr("Requests", "Peticiones"),
  conversion: tr("Conversion", "Conversión"),
  activation: tr("Activation of new people", "Activación de personas nuevas"),
  purchases: tr("People with a first payment", "Personas con un primer pago"),
};
export const metricName = (metric: string) =>
  Object.hasOwn(METRIC_NAMES, metric) ? METRIC_NAMES[metric as RecommendationMetric] : metric;

export const VERDICTS: Record<MetricVerdict, string> = {
  harm: tr("Worse beyond the margin", "Peor, fuera del margen"),
  worse: tr("Worse", "Peor"),
  early_sign: tr("Early sign", "Señal temprana"),
  unclear: tr("Not clear yet", "Aún no está claro"),
  insufficient: tr("Not enough evidence", "Evidencia insuficiente"),
  safe: tr("Within the margin", "Dentro del margen"),
};
export const isBad = (verdict: string) => verdict === "harm" || verdict === "worse" || verdict === "early_sign";

export const LIMITS: Record<MetricLimit, string> = {
  investigate: tr("Investigate", "Investigar"),
  pause: tr("Pause", "Pausar"),
  rollback: tr("Consider a rollback", "Considerar volver atrás"),
};

export const marginText = ({ margin }: Pick<MetricEvidence, "margin">) =>
  margin.kind === "points"
    ? `${decimal(margin.value * 100, 2)} ${tr("pp", "p. p.")}`
    : tr(`${pct(margin.value)} of the baseline`, `${pct(margin.value)} de la referencia`);

/** One sentence for each doubt or limit. Those that a newer server invents are left out. */
export const doubtTexts = (codes: string[], settings: RecommendationSettings): string[] => {
  const texts: Record<string, string> = {
    no_baseline: tr(
      "There is no earlier update for everyone to compare it with.",
      "No hay una actualización anterior para todos con la que compararla.",
    ),
    too_soon: tr("The first check has not come yet.", "Aún no ha llegado la primera revisión."),
    no_overlap: tr("The two releases were never seen at the same time.", "Las dos versiones nunca se vieron a la vez."),
    few_users: tr(
      `One of the two has fewer than ${int(settings.minUsers)} people.`,
      `Una de las dos tiene menos de ${int(settings.minUsers)} personas.`,
    ),
    short_window: tr(
      `Both were in use for less than ${int(settings.minHours)} hours.`,
      `Las dos estuvieron en uso menos de ${int(settings.minHours)} horas.`,
    ),
    low_coverage: tr(
      `Less than ${pct(settings.minCoverage)} of the records say which release they ran.`,
      `Menos del ${pct(settings.minCoverage)} de los registros dicen qué versión usaban.`,
    ),
    hidden_crashes: tr(
      "There are more crash reports without a session, which are in no percentage.",
      "Hay más informes de cierre sin sesión, que no están en ningún porcentaje.",
    ),
    less_exposure: tr(
      "People used this release less than half as much, so problems had less time to appear.",
      "Esta versión se usó menos de la mitad, así que los problemas tuvieron menos tiempo para aparecer.",
    ),
    more_exposure: tr(
      "People used this release more than twice as much, so problems had more time to appear.",
      "Esta versión se usó más del doble, así que los problemas tuvieron más tiempo para aparecer.",
    ),
    low_adoption: tr(
      "Far fewer people were seen running it than were offered it. Check that it starts.",
      "Se vio a muchas menos personas usándola que a las que se ofreció. Comprueba que arranca.",
    ),
    external_incident: tr(
      "An incident outside the app may explain part of the difference.",
      "Una incidencia externa a la app puede explicar parte de la diferencia.",
    ),
    period_over: tr(
      "The evaluation is over. Nothing after its last check was read.",
      "La evaluación terminó. No se leyó nada posterior a su última revisión.",
    ),
    shared_users: tr(
      `More than ${pct(settings.maxSharedUsers)} of the people ran both releases, which distorts what they do.`,
      `Más del ${pct(settings.maxSharedUsers)} de las personas usaron las dos versiones, y eso distorsiona lo que hacen.`,
    ),
    no_rollback: tr(
      "No earlier update could be verified to go back to.",
      "No se pudo verificar ninguna actualización anterior a la que volver.",
    ),
    nothing_to_pause: tr("It has no open rollout to pause.", "No tiene una distribución abierta que pausar."),
  };
  return codes.flatMap((code) => (Object.hasOwn(texts, code) ? [texts[code] as string] : []));
};

/** Why it recommends that, one sentence for each reason. */
export const reasonTexts = (r: ReleaseRecommendation, settings: RecommendationSettings): string[] =>
  r.reasons.flatMap(({ code, metric, verdict }) => {
    if (code === "signal" && metric)
      return [`${metricName(metric)}: ${(verdict ? VERDICTS[verdict] : tr("Worse", "Peor")).toLowerCase()}.`];
    if (code === "not_proven" && metric)
      return [
        tr(
          `${metricName(metric)}: not proven to be within its margin.`,
          `${metricName(metric)}: sin demostrar que esté dentro de su margen.`,
        ),
      ];
    return doubtTexts([code], settings);
  });

const CHECKS: Record<string, string> = {
  earlier_update: tr(
    "There is an earlier update for everyone, on the same channel, platform, runtime and key",
    "Hay una actualización anterior para todos, del mismo canal, plataforma, runtime y clave",
  ),
  compared: tr("It is the one compared here", "Es la que se compara aquí"),
  other_content: tr("Its content is different", "Su contenido es distinto"),
  newest: tr("Nothing newer was published after this update", "No se publicó nada después de esta actualización"),
  files: tr("All its files are on this server", "Todos sus archivos están en este servidor"),
  certificate: tr("Its certificate is valid", "Su certificado es válido"),
  updates_on: tr("The app serves OTA updates", "La app sirve actualizaciones OTA"),
};
export const checkText = (check: string) => (Object.hasOwn(CHECKS, check) ? (CHECKS[check] as string) : check);

/** Why a figure has no verdict. */
export const lackText = (reason: ComparisonReason, unit: MetricEvidence["unit"], settings: RecommendationSettings) =>
  reasonText(
    reason,
    {
      thresholds: { minUsers: settings.minUsers, minMeasuredUsers: 30, minChange: 0 },
      followUpHours: settings.followUpHours,
    },
    unit,
  );
