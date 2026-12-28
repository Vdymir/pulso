// The figures of a release comparison as lines of a table, and the words for what they say.
import type {
  Compared,
  ComparedEvent,
  ComparedLatency,
  ComparedShare,
  ComparisonReason,
  ComparisonResult,
  ReleaseComparison,
  Sides,
} from "../../api.ts";
import { counted, int, ms, pct } from "../../format.ts";
import { decimal, tr } from "../../locale.ts";

type Metrics = NonNullable<ReleaseComparison["metrics"]>;

/** One comparison of two values, ready for the table. */
export interface Line {
  name: string;
  /** Tells apart two lines with the same name, such as the percentiles of a screen. */
  detail?: string;
  unit: "share" | "ms";
  /** What each value was counted from. */
  sample: Sides<string>;
  users: Sides<number>;
  count: Sides<number> | null;
  samples: Sides<number> | null;
  /** Requests that failed, over all of them. A route that fails fast looks quicker. */
  failed?: Sides<number | null>;
  compared: Compared;
}

export const RESULTS: Record<ComparisonResult, string> = {
  worse: tr("Worse", "Peor"),
  better: tr("Better", "Mejor"),
  no_clear_difference: tr("No clear difference", "Sin diferencia clara"),
  insufficient: tr("Not enough evidence", "Evidencia insuficiente"),
};

/** Why there is not enough evidence. */
export const reasonText = (
  reason: ComparisonReason,
  { thresholds, followUpHours }: Pick<ReleaseComparison, "thresholds" | "followUpHours">,
  unit: Line["unit"],
) => {
  const needed = unit === "ms" ? thresholds.minMeasuredUsers : thresholds.minUsers;
  return {
    no_overlap: tr("never seen at the same time", "nunca se vieron a la vez"),
    no_data: tr("no data on either side", "sin datos en ningún lado"),
    few_users: tr(`needs ${int(needed)} people on each side`, `necesita ${int(needed)} personas por lado`),
    follow_up: tr(
      `too soon: ${int(followUpHours)} h have not passed for enough people`,
      `es pronto: aún no han pasado ${int(followUpHours)} h para suficientes personas`,
    ),
    different_sources: tr("startup counts from different moments", "el arranque cuenta desde momentos distintos"),
    wide_tail: tr("too few slow measurements", "muy pocas mediciones lentas"),
  }[reason];
};

const signed = (n: number, text: string) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${text}`;
export const valueText = (unit: Line["unit"], n: number | null) => (unit === "share" ? pct(n) : ms(n));
/** A difference: percentage points for shares, time for percentiles. */
export const differenceText = (unit: Line["unit"], n: number) =>
  unit === "share" ? signed(n, `${decimal(Math.abs(n * 100), 1)} ${tr("pp", "p. p.")}`) : signed(n, ms(Math.abs(n)));
export const changeText = (n: number) => signed(n, pct(Math.abs(n)));

const both = <T>(make: (side: "baseline" | "candidate") => T): Sides<T> => ({
  baseline: make("baseline"),
  candidate: make("candidate"),
});

const share = (name: string, x: ComparedShare, detail?: string): Line => ({
  name,
  ...(detail ? { detail } : {}),
  unit: "share",
  sample: both((side) => tr(`${int(x.count[side])} of ${int(x.users[side])}`, `${int(x.count[side])} de ${int(x.users[side])}`)),
  users: x.users,
  count: x.count,
  samples: null,
  compared: x,
});
const latency = (name: string, x: ComparedLatency, failed?: Sides<number | null>): Line[] =>
  (["p50", "p95"] as const).map((p) => ({
    name,
    detail: p,
    unit: "ms",
    sample: both((side) => {
      const people = counted(x.users[side], tr("person", "persona"), tr("people", "personas"));
      return failed ? `${people}, ${tr(`${pct(failed[side])} failed`, `${pct(failed[side])} con fallo`)}` : people;
    }),
    users: x.users,
    count: null,
    samples: x.samples,
    ...(failed ? { failed } : {}),
    compared: x[p],
  }));

const filteredNote = tr("filtered", "filtrado");
const eventLine = (name: string, x: ComparedEvent) => share(name, x, x.filtered ? `${x.event} · ${filteredNote}` : x.event);

export const stabilityLines = (m: Metrics): Line[] => [
  share(tr("People with a crash", "Personas con un cierre"), m.crashes),
  share(tr("People with another error", "Personas con otro error"), m.errors),
];
export const speedLines = (m: Metrics): Line[] => [
  ...latency(tr("App start", "Arranque de la app"), m.startup),
  ...m.screens.rows.flatMap((x) => latency(x.screen, x)),
  ...m.http.rows.flatMap((x) => latency(`${x.method} ${x.host}${x.path}`, x, x.failureRate)),
];
export const behaviorLines = (m: Metrics): Line[] => [
  ...(m.conversion ? [eventLine(tr("Conversion", "Conversión"), m.conversion)] : []),
  ...(m.activation ? [eventLine(tr("Activation of new people", "Activación de personas nuevas"), m.activation)] : []),
  ...(m.funnel?.steps ?? []).flatMap(({ event, filtered, count, comparison }, i) =>
    comparison && m.funnel
      ? [
          share(
            tr(`Funnel, step ${i + 1}`, `Embudo, paso ${i + 1}`),
            { ...comparison, count, users: m.funnel.users },
            filtered ? `${event} · ${filteredNote}` : event,
          ),
        ]
      : [],
  ),
];
export const purchaseLines = (m: Metrics): Line[] => [
  share(tr("People with a first payment", "Personas con un primer pago"), m.purchases),
];

/** What to keep in mind, in the order the server gives it. Notes a newer server invents are left out. */
export const noteTexts = (data: ReleaseComparison): string[] => {
  const texts: Record<string, string> = {
    no_overlap: tr(
      "These releases were never seen at the same time in this period. Choose a longer one, or give each release its own dates.",
      "Estas versiones nunca se vieron a la vez en este periodo. Elige uno más largo o da a cada versión sus propias fechas.",
    ),
    historical: tr(
      "Each release has its own dates, so seasons, campaigns and anything else that changed in between are in the difference.",
      "Cada versión tiene sus propias fechas, así que la temporada, las campañas y todo lo que cambió entre medias está en la diferencia.",
    ),
    different_lengths: tr("One period is longer than the other.", "Un periodo es más largo que el otro."),
    under_a_week: tr(
      "It covers less than a week, so some days of the week are missing.",
      "Cubre menos de una semana, así que faltan días de la semana.",
    ),
    shared_users: tr(
      `People who ran both releases (${int(data.coverage.sharedUsers)}) count on both sides, each time with what they did there.`,
      `Quienes usaron las dos versiones (${int(data.coverage.sharedUsers)}) cuentan en ambos lados, cada vez con lo que hicieron allí.`,
    ),
    new_user_mix: tr(
      "One side has clearly more new people, who behave differently. Compare only new or only returning people.",
      "Un lado tiene claramente más personas nuevas, que se comportan distinto. Compara solo personas nuevas o solo las que vuelven.",
    ),
    mixed_updates: tr(
      "A release has several OTA updates inside. Compare by OTA update to tell them apart.",
      "Una versión incluye varias actualizaciones OTA. Compara por actualización OTA para distinguirlas.",
    ),
    unknown_records: tr(
      "Many records do not say which release they ran. They are on neither side.",
      "Muchos registros no dicen qué versión usaban. No están en ningún lado.",
    ),
    detached_fatals: tr(
      "Some crash reports have no session, such as native crashes sent on the next launch. They are in no percentage.",
      "Algunos informes de cierre no tienen sesión, como los nativos que se envían en el siguiente arranque. No están en ningún porcentaje.",
    ),
    unattributed_purchases: tr(
      "Some purchases cannot be placed on a release and are in no percentage.",
      "Algunas compras no se pueden asignar a una versión y no están en ningún porcentaje.",
    ),
    sampled: tr("Only the newest 200,000 measurements were read.", "Solo se leyeron las 200.000 mediciones más recientes."),
  };
  return data.notes.flatMap((note) => (Object.hasOwn(texts, note) ? [texts[note] as string] : []));
};
