// What the impact of an incident says, in words. Never that the service caused something.
import type { ImpactMeasure, IncidentImpact, TelemetryFlow, TelemetryRequest } from "../../api.ts";
import { counted, int, pct } from "../../format.ts";
import type { Urgency } from "../../level.tsx";
import { tr } from "../../locale.ts";

const word = (table: Record<string, string>, key: string) => (Object.hasOwn(table, key) ? table[key]! : key);

const LEVELS: Record<string, { level: Urgency; label: string; text: string }> = {
  not_measured: {
    level: "quiet",
    label: tr("Not known", "No se sabe"),
    text: tr(
      "There is not enough data to say anything. It does not mean that nobody was affected.",
      "No hay datos suficientes para decir nada. No significa que nadie se viera afectado.",
    ),
  },
  no_rise: {
    level: "ok",
    label: tr("No rise seen", "Sin subida visible"),
    text: tr(
      "There was enough data to see a rise of 5 points in failed requests or errors, and there was none. A smaller one may have gone unseen.",
      "Había datos para ver una subida de 5 puntos en peticiones fallidas o errores, y no la hubo. Una menor puede no haberse visto.",
    ),
  },
  same_time: {
    level: "watch",
    label: tr("Only at the same time", "Solo coincide en el tiempo"),
    text: tr(
      "Something got worse in the app meanwhile, and nothing ties it to this service.",
      "Algo empeoró en la app mientras tanto, y nada lo une a este servicio.",
    ),
  },
  service_requests: {
    level: "watch",
    label: tr("Seen in its requests", "Visto en sus peticiones"),
    text: tr(
      "Requests to this service got worse, but there are other possible explanations, or not enough to leave them out.",
      "Las peticiones a este servicio empeoraron, pero hay otras explicaciones posibles, o faltan datos para descartarlas.",
    ),
  },
  service_only: {
    level: "act",
    label: tr("Seen in its requests, and clearly more than in others", "Visto en sus peticiones, y claramente más que en otras"),
    text: tr(
      "Requests to this service got worse, the others did not as much, and nothing else known explains it. It is the strongest evidence that Pulso gives, and it is not a proof.",
      "Las peticiones a este servicio empeoraron, las demás no tanto, y nada más que se sepa lo explica. Es el indicio más fuerte que da Pulso, y no es una prueba.",
    ),
  },
};
/** A level that a newer server invents is shown with its own name. */
export const levelText = (level: string) =>
  Object.hasOwn(LEVELS, level) ? LEVELS[level]! : { level: "quiet" as const, label: level, text: "" };

const MEASURES: Record<string, string> = {
  service_failures: tr("Failed requests to the service", "Peticiones fallidas al servicio"),
  service_slow: tr("Slow requests to the service", "Peticiones lentas al servicio"),
  other_failures: tr("Failed requests to other places", "Peticiones fallidas a otros sitios"),
  other_slow: tr("Slow requests to other places", "Peticiones lentas a otros sitios"),
  errors: tr("Errors", "Errores"),
  crashes: tr("Crashes", "Cierres inesperados"),
  flow: tr("Completed the flow", "Completaron el flujo"),
  other_requests_steady: tr("Requests to other places did not rise as much", "Las peticiones a otros sitios no subieron tanto"),
};
export const measureText = (measure: string) => word(MEASURES, measure);
/** What got worse, where a completed flow is the opposite. */
export const seenText = (measure: string) =>
  measure === "flow" ? tr("Fewer people completed a flow", "Menos personas completaron un flujo") : measureText(measure);
export const flowText = ({ from, to, withinMinutes }: TelemetryFlow) =>
  tr(`${from.name} to ${to.name}, within ${withinMinutes} min`, `${from.name} a ${to.name}, en ${withinMinutes} min`);
export const requestText = ({ host, path }: TelemetryRequest) =>
  `${host ?? tr("the web page’s own origin, ", "el propio origen de la web, ")}${path ?? ""}`;

const AGAINST: Record<string, string> = {
  began_before: tr("It was already high before the outage.", "Ya estaba alto antes de la caída."),
  goes_on_after: tr("It was still high after the recovery.", "Seguía alto después de la recuperación."),
  other_requests_too: tr(
    "Requests to other places got worse too, or it is not clear that they did less. The network of people may explain it.",
    "Las peticiones a otros sitios también empeoraron, o no está claro que menos. Puede explicarlo la red de las personas.",
  ),
  release: tr(
    "A deployment, update or new version came at the same time.",
    "Llegó a la vez un despliegue, una actualización o una versión nueva.",
  ),
  external_incident: tr(
    "Somebody wrote down an external incident at the same time.",
    "Alguien anotó un incidente externo en ese momento.",
  ),
  shared_host: tr(
    "Another service has the same requests, so it may be that one.",
    "Otro servicio tiene las mismas peticiones, así que puede ser ese.",
  ),
  service_requests_steady: tr(
    "Requests to this service did not get clearly worse.",
    "Las peticiones a este servicio no empeoraron claramente.",
  ),
  other_service_down: tr("Another service was down too.", "También estaba caído otro servicio."),
};
export const againstText = (code: string) => word(AGAINST, code);

const LIMITS: Record<string, string> = {
  too_soon: tr("It began less than 5 minutes ago.", "Empezó hace menos de 5 minutos."),
  no_join: tr(
    "Nothing says which requests go to this service. Choose them in Services, with “Link to the app”.",
    "Nada dice qué peticiones van a este servicio. Elígelas en Servicios, con «Unir con la app».",
  ),
  no_requests: tr(
    "The app sent no request to this service at those hours. It may not record requests, or people did not allow performance data.",
    "La app no envió ninguna petición a este servicio a esas horas. Puede que no las registre, o que nadie permitiera los datos de rendimiento.",
  ),
  no_control: tr(
    "There are too few requests to other places to compare with.",
    "Hay muy pocas peticiones a otros sitios para comparar.",
  ),
  no_flows: tr(
    "No flow was chosen for this service, so conversion is not known.",
    "No se eligió ningún flujo para este servicio, así que no se sabe nada de la conversión.",
  ),
  few_people: tr("Too few people used the app meanwhile.", "Muy pocas personas usaron la app mientras tanto."),
  few_days: tr("Too few days before to compare with.", "Hay muy pocos días anteriores para comparar."),
  wide_range: tr(
    "Usual days are too different from each other, or people too few, to leave out a rise of 5 points.",
    "Los días habituales son muy distintos entre sí, o hay pocas personas, para descartar una subida de 5 puntos.",
  ),
  telemetry_stopped: tr(
    "Nothing arrived from the app when it usually does. That is no proof that all went well.",
    "No llegó nada de la app cuando suele llegar. Eso no prueba que todo fuera bien.",
  ),
  fewer_people: tr(
    "There were fewer than half of the usual people. The ones missing may be the ones affected.",
    "Hubo menos de la mitad de las personas habituales. Las que faltan pueden ser las afectadas.",
  ),
  still_arriving: tr(
    "Data from people who were offline may still arrive.",
    "Aún pueden llegar datos de quien estaba sin conexión.",
  ),
  environment_unknown: tr(
    "The app does not say its environment, so all its data is used.",
    "La app no dice su entorno, así que se usan todos sus datos.",
  ),
  environment_missing: tr("The app sent nothing from this environment.", "La app no envió nada de este entorno."),
  not_observed: tr(
    "Pulso was not looking for a while, and that time is left out.",
    "Pulso no miró durante un rato, y ese tiempo queda fuera.",
  ),
  first_hours: tr("Only the first 24 hours are measured.", "Solo se miden las primeras 24 horas."),
  many_rows: tr(
    "There is so much data that only the first part is measured.",
    "Hay tantos datos que solo se mide la primera parte.",
  ),
  imprecise_times: tr(
    "It is not known exactly when it began or was up.",
    "No se sabe con exactitud cuándo empezó o estuvo activo.",
  ),
  other_releases_before: tr(
    "Most of the days before ran other versions.",
    "Los días anteriores tenían sobre todo otras versiones.",
  ),
  unwatched_days: tr(
    "Some of the days before were not monitored, so the service may have been down on them.",
    "Algunos de los días anteriores no se vigilaban, así que el servicio pudo estar caído en ellos.",
  ),
  in_maintenance: tr("It began during maintenance.", "Empezó durante un mantenimiento."),
};
/** What the backends sent about the failed requests. Nothing received does not say that a request did not arrive. */
export const reachText = (r: NonNullable<IncidentImpact["reach"]>) =>
  [
    tr(
      `Of ${int(r.failed)}, ${int(r.reached)} reached a backend`,
      `De ${int(r.failed)}, ${int(r.reached)} llegaron a un backend`,
    ),
    r.notReceived > 0 &&
      tr(
        `${int(r.notReceived)} carried the trace and no span was received, which does not prove that they did not arrive`,
        `${int(r.notReceived)} llevaban la traza y no se ha recibido ningún span, lo que no prueba que no llegaran`,
      ),
    r.noContext + r.unknown > 0 &&
      tr(
        `${int(r.noContext + r.unknown)} did not carry it, or the SDK does not say`,
        `${int(r.noContext + r.unknown)} no la llevaban, o el SDK no lo dice`,
      ),
    r.notChecked > 0 && tr(`${int(r.notChecked)} were not looked at`, `${int(r.notChecked)} no se han mirado`),
  ]
    .filter(Boolean)
    .join("; ");

export const limitText = (code: string) => word(LIMITS, code);

const DAYS: Record<string, string> = {
  incident: tr("another incident", "otro incidente"),
  maintenance: tr("maintenance", "mantenimiento"),
  external_incident: tr("an external incident", "un incidente externo"),
  no_data: tr("no data", "sin datos"),
  other_release: tr("other versions", "otras versiones"),
  not_needed: tr("not needed", "no hacían falta"),
};
/** "14 of 28 days. Left out: 13 not needed, 1 another incident". */
export const daysText = (days: IncidentImpact["days"]) => {
  const used = days.filter((x) => x.used).length;
  const out = new Map<string, number>();
  for (const { reason } of days) if (reason !== null) out.set(reason, (out.get(reason) ?? 0) + 1);
  const left = [...out].map(([reason, n]) => `${word(DAYS, reason)} (${int(n)})`).join(", ");
  const text = tr(
    `The same hours of ${used} of the ${days.length} days before.`,
    `Las mismas horas de ${used} de los ${days.length} días anteriores.`,
  );
  return left ? `${text} ${tr("Left out", "Fuera")}: ${left}.` : text;
};

const RESULTS: Record<string, string> = {
  worse: tr("Worse", "Peor"),
  no_clear_change: tr("No clear change", "Sin cambio claro"),
  insufficient: tr("Not enough data", "Faltan datos"),
};
export const resultText = (result: string) => word(RESULTS, result);
export const shareOfPeople = (x: ImpactMeasure["outage"]) =>
  x === null ? "—" : tr(`${pct(x.share)} of ${int(x.people)}`, `${pct(x.share)} de ${int(x.people)}`);

const RELEASES: Record<string, string> = {
  deployment: tr("Deployment", "Despliegue"),
  update: tr("Update", "Actualización"),
  version: tr("New version", "Versión nueva"),
};
export const releaseKind = (kind: string) => word(RELEASES, kind);

export const activityText = ({ people, usual }: IncidentImpact["activity"]) =>
  usual === null
    ? counted(people, tr("person", "persona"), tr("people", "personas"))
    : tr(
        `${int(people)}, usually ${int(usual.low)} to ${int(usual.high)}`,
        `${int(people)}, normalmente de ${int(usual.low)} a ${int(usual.high)}`,
      );
