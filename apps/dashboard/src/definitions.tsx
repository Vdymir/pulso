import type { ReactNode } from "react";
import { tr } from "./locale.ts";
import { int, pct } from "./format.ts";

/** How each metric is computed, in the dashboard's language. Keep in sync with apps/server/src/metrics.ts. */
const DEFINITIONS = {
  activeUsers: () => [
    tr("Active users", "Usuarios activos"),
    tr(
      "Distinct users with a session that started in the period. A user is their user ID, or their anonymous ID until they are identified. Sessions without either are not counted.",
      "Usuarios distintos con una sesión iniciada en el período. Se identifican por su ID de usuario o, hasta que se identifican, por su ID anónimo. Las sesiones sin ninguno no cuentan.",
    ),
  ],
  newUsers: () => [
    tr("New users", "Usuarios nuevos"),
    tr("Users whose first session ever started in the period.", "Usuarios cuya primera sesión se inició en el período."),
  ],
  dauWauMau: () => [
    "DAU · WAU · MAU",
    tr(
      "Distinct users active in the last 1, 7 and 30 days, counted back from now. They ignore the selected period.",
      "Usuarios distintos activos en los últimos 1, 7 y 30 días contados desde ahora. No dependen del período elegido.",
    ),
  ],
  sessions: () => [
    tr("Sessions", "Sesiones"),
    tr(
      "Sessions that started in the period. Duration is the reported duration or, if longer, the time from start to last activity.",
      "Sesiones iniciadas en el período. La duración es la informada o, si es mayor, el tiempo desde el inicio hasta la última actividad.",
    ),
  ],
  netRevenue: () => [
    tr("Net revenue", "Ingresos netos"),
    tr(
      "Production purchases and renewals in the period minus refunds, in USD before store fees and taxes. Sandbox is excluded unless you include it.",
      "Compras y renovaciones de producción del período menos reembolsos, en USD antes de comisiones e impuestos. Sandbox queda fuera salvo que lo incluyas.",
    ),
  ],
  mrr: () => [
    "MRR",
    tr(
      "Monthly value of the subscriptions active now, including those with billing issues, from each one's last paid price. Trials are excluded.",
      "Valor mensual de las suscripciones activas ahora, incluidas las que tienen problemas de cobro, según el último precio pagado. Excluye pruebas gratuitas.",
    ),
  ],
  activeSubscriptions: () => [
    tr("Active subscriptions", "Suscripciones activas"),
    tr(
      "Paid subscriptions whose latest known expiration is in the future, counted now rather than over the period.",
      "Suscripciones de pago cuya última expiración conocida es futura, contadas ahora y no durante el período.",
    ),
  ],
  arpu: () => [
    "ARPU · ARPPU",
    tr(
      "Net revenue in the period divided by active users (ARPU) or by users with a purchase in the period (ARPPU).",
      "Ingresos netos del período divididos entre usuarios activos (ARPU) o entre usuarios con una compra en el período (ARPPU).",
    ),
  ],
  payerConversion: () => [
    tr("Paid conversion", "Conversión a pago"),
    tr(
      "Identified users with a purchase in the period divided by active users. RevenueCat anonymous IDs cannot be matched and are left out.",
      "Usuarios identificados con una compra en el período divididos entre usuarios activos. Los ID anónimos de RevenueCat no se pueden asociar y quedan fuera.",
    ),
  ],
  funnel: () => [
    tr("Funnel conversion", "Conversión del embudo"),
    tr(
      "Each user counts once, at the furthest step reached in one attempt: steps in order, all within the window from that attempt's first step. Every repeat of the first step opens a new attempt; steps from different attempts are never combined. Only identified users with events in the period count.",
      "Cada usuario cuenta una vez, en el paso más avanzado que alcanzó en un mismo intento: pasos en orden y todos dentro de la ventana desde el primer paso de ese intento. Cada repetición del primer paso abre un intento nuevo y nunca se combinan pasos de intentos distintos. Solo cuentan usuarios con ID y eventos en el período.",
    ),
  ],
  funnelTime: () => [
    tr("Median time", "Tiempo mediano"),
    tr(
      "Median time from the previous step within the attempt that went furthest.",
      "Mediana del tiempo desde el paso anterior dentro del intento que llegó más lejos.",
    ),
  ],
  funnelOpen: () => [
    tr("Open funnel", "Embudo abierto"),
    tr(
      "Users may enter at any step and must then continue through the following steps in order, with the same window and attempt rules. Overall conversion divides by every user who entered at some step; step conversion counts users who went from the previous step to this one in one attempt.",
      "Los usuarios pueden entrar en cualquier paso y después deben seguir los pasos siguientes en orden, con la misma ventana y las mismas reglas de intento. La conversión total divide entre todos los que entraron en algún paso; la conversión por paso cuenta a quienes pasaron del paso anterior a este en un mismo intento.",
    ),
  ],
  funnelFilters: () => [
    tr("Step filters", "Filtros por paso"),
    tr(
      "A filtered step only matches events whose properties meet every condition. Values compare as text, except greater and less than, which compare numbers. A missing property matches “is not” and “is not set”.",
      "Un paso filtrado solo cuenta eventos cuyas propiedades cumplen todas las condiciones. Los valores se comparan como texto, salvo mayor y menor que, que comparan números. Una propiedad ausente cumple «no es» y «no existe».",
    ),
  ],
  funnelBreakdown: () => [
    tr("Funnel breakdown", "Desglose del embudo"),
    tr(
      "Each user belongs to the platform or app version of the event that let them enter the funnel. The 15 largest segments are shown.",
      "Cada usuario pertenece a la plataforma o versión de la app del evento con el que entró en el embudo. Se muestran los 15 segmentos más grandes.",
    ),
  ],
  paths: () => [
    tr("Paths", "Rutas"),
    tr(
      "Screens and events in the same session after (or before) the first occurrence of the chosen event. Each session counts once. Smaller branches merge into “Other events” and up to the 5,000 most recent sessions are read.",
      "Pantallas y eventos de la misma sesión después (o antes) de la primera vez que ocurre el evento elegido. Cada sesión cuenta una vez. Las ramas pequeñas se agrupan en «Otros eventos» y se leen como máximo las 5.000 sesiones más recientes.",
    ),
  ],
  experimentConversion: () => [
    tr("Experiment conversion", "Conversión del experimento"),
    tr(
      "Users in a variant who triggered the goal event after their first exposure in the run, until the run end or the conversion window. The range is a 95% Wilson interval.",
      "Usuarios de una variante que dispararon el evento objetivo tras su primera exposición en la ejecución, hasta el fin o la ventana de conversión. El rango es un intervalo de Wilson al 95 %.",
    ),
  ],
  experimentDifference: () => [
    tr("Difference vs. control", "Diferencia frente al control"),
    tr(
      "Conversion difference in percentage points with a 95% Newcombe interval, and revenue per user difference with a 95% normal interval. It is clear only when the interval excludes zero.",
      "Diferencia de conversión en puntos porcentuales con un intervalo de Newcombe al 95 % y diferencia de ingresos por usuario con un intervalo normal al 95 %. Solo es clara si el intervalo excluye el cero.",
    ),
  ],
  experimentSrm: () => [
    tr("Split check (SRM)", "Comprobación del reparto (SRM)"),
    tr(
      "A chi-square goodness-of-fit test of exposed users per variant against the expected weights. Below p = 0.001 the split is a sample ratio mismatch and the verdict is blocked. It runs once every variant expects at least 5 users; values outside the variants are listed but not tested.",
      "Prueba chi-cuadrado de bondad de ajuste de los usuarios expuestos por variante frente a los pesos esperados. Por debajo de p = 0,001 el reparto está descuadrado (SRM) y el veredicto se bloquea. Se calcula cuando cada variante espera al menos 5 usuarios; los valores que no son variantes se muestran pero no se prueban.",
    ),
  ],
  experimentVerdict: () => [
    tr("Verdict", "Veredicto"),
    tr(
      "Split mismatch first, then collecting until every variant has 100 exposed users, the run has lasted 7 days and the planned end has passed. After that, a variant is better or worse when the 95% interval of its difference excludes zero, and inconclusive otherwise.",
      "Primero el descuadre del reparto; después, recogiendo datos hasta que cada variante tiene 100 usuarios expuestos, la ejecución dura 7 días y ha pasado el fin previsto. A partir de ahí una variante es mejor o peor cuando el intervalo del 95 % de su diferencia excluye el cero, y no concluyente si no.",
    ),
  ],
  experimentGuardrails: () => [
    tr("Guardrails", "Métricas de protección"),
    tr(
      "Per variant, from each user's first exposure: users with a crash and users with a non-fatal error out of exposed users, production payers with a refund out of payers, and for latency the p75 plus the share of users whose median is above the control's p75. A variant is worse when the 95% Newcombe interval of its difference with the control is above zero. Crashed sessions are shown without an interval.",
      "Por variante, desde la primera exposición de cada usuario: usuarios con un cierre y usuarios con un error no fatal sobre los expuestos, pagadores de producción con un reembolso sobre los pagadores y, para la latencia, el p75 y la proporción de usuarios cuya mediana supera el p75 del control. Una variante es peor cuando el intervalo de Newcombe al 95 % de su diferencia con el control está por encima de cero. Las sesiones con cierre se muestran sin intervalo.",
    ),
  ],
  ltv: () => [
    tr("LTV by cohort", "LTV por cohorte"),
    tr(
      "Users are grouped by the UTC week (from Monday) or month of their first session, or by that session's platform. Dn is the net production revenue (refunds subtracted, sandbox excluded) of the first n + 1 days after the first session, divided by every user who reached it, paying or not. ARPU and ARPPU are to date.",
      "Los usuarios se agrupan por la semana UTC (desde el lunes) o el mes de su primera sesión, o por la plataforma de esa sesión. Dn son los ingresos netos de producción (menos reembolsos, sin sandbox) de los primeros n + 1 días tras la primera sesión, divididos entre todos los usuarios que llegaron, paguen o no. ARPU y ARPPU son hasta hoy.",
    ),
  ],
  ltvMaturity: () => [
    tr("Incomplete LTV cells", "Celdas de LTV incompletas"),
    tr(
      "A user counts towards Dn only after n + 1 full days since their first session. A hatched cell covers only those users and shows how many of the group they are. Values are never extrapolated.",
      "Un usuario cuenta en Dn solo cuando han pasado n + 1 días completos desde su primera sesión. Una celda rayada cubre solo a esos usuarios y muestra cuántos son del grupo. Los valores nunca se extrapolan.",
    ),
  ],
  comparisonSides: () => [
    tr("Who is in each release", "Quién está en cada versión"),
    tr(
      "People with a session, event or measurement that says it ran that release. While both were in use, each side covers the same dates: from when the later one was first seen to when the first of them was last seen. Being offered an update does not count, and records that do not say their release are on neither side.",
      "Personas con una sesión, un evento o una medición que dice que usaba esa versión. Mientras las dos estaban en uso, ambos lados cubren las mismas fechas: desde que se vio por primera vez la más tardía hasta que se vio por última vez la primera en desaparecer. Que se ofrezca una actualización no cuenta, y los registros que no dicen su versión no están en ningún lado.",
    ),
  ],
  comparisonEvidence: () => [
    tr("Worse, better and not enough evidence", "Peor, mejor y evidencia insuficiente"),
    tr(
      "Ranges are 95% intervals, wider when several figures are read together. A release is worse or better only when the whole interval of the difference is on one side of zero and, for times, the change is at least 5%. No clear difference does not mean equal: read the interval. Shares need 100 people on each side and times 30. Even without real changes, some comparison will look clear now and then.",
      "Los rangos son intervalos del 95 %, más amplios cuando varias cifras se leen juntas. Una versión es peor o mejor solo si todo el intervalo de la diferencia queda a un lado del cero y, en los tiempos, el cambio es de al menos el 5 %. Sin diferencia clara no significa iguales: mira el intervalo. Los porcentajes necesitan 100 personas por lado y los tiempos, 30. Aunque nada cambie de verdad, alguna comparación parecerá clara de vez en cuando.",
    ),
  ],
  comparisonFollowUp: () => [
    tr("Following each person", "Seguimiento de cada persona"),
    tr(
      "Conversion and purchases count from each person's first record on that release, and activation from the first session of new people. Only people whose whole follow-up time has passed are in the percentage, and only what they did on the same release counts.",
      "La conversión y las compras cuentan desde el primer registro de cada persona en esa versión, y la activación desde la primera sesión de las personas nuevas. En el porcentaje solo están quienes ya completaron su tiempo de seguimiento, y solo cuenta lo que hicieron en la misma versión.",
    ),
  ],
} satisfies Record<string, () => [string, string]>;

export type MetricId = keyof typeof DEFINITIONS;

/** What the reserved events that SDKs send on their own mean. Keep in sync with protocol/README.md. */
const RESERVED_EVENTS: Record<string, () => string> = {
  campaign_open: () => tr("Campaign that brought this app open", "Campaña que trajo esta apertura de la app"),
  app_installed: () => tr("First launch after install (reserved name)", "Primer arranque tras instalar (nombre reservado)"),
  app_updated: () =>
    tr("First launch after an app update (reserved name)", "Primer arranque tras actualizar la app (nombre reservado)"),
  app_opened: () =>
    tr("App opened or back from the background (reserved name)", "App abierta o de vuelta del segundo plano (nombre reservado)"),
  app_backgrounded: () => tr("App sent to the background (reserved name)", "App enviada al segundo plano (nombre reservado)"),
  element_clicked: () => tr("Click on a web link or button (reserved name)", "Clic en un enlace o botón web (nombre reservado)"),
};

/** A short description of a reserved event, or undefined for the app's own events. */
export const reservedEvent = (name: string): string | undefined =>
  Object.hasOwn(RESERVED_EVENTS, name) ? RESERVED_EVENTS[name]!() : undefined;

/** The terms and their meaning, for places that already have their own way to open them. */
export const DefinitionList = ({ metrics }: { metrics: MetricId[] }) => (
  <dl>
    {metrics.map((id) => {
      const [term, description] = DEFINITIONS[id]();
      return [<dt key={`${id}-t`}>{term}</dt>, <dd key={`${id}-d`}>{description}</dd>];
    })}
  </dl>
);

/** A collapsible list of metric definitions, with optional data coverage below it. `inline` drops the card frame. */
export function Definitions({ metrics, inline, children }: { metrics: MetricId[]; inline?: boolean; children?: ReactNode }) {
  return (
    <details className={inline ? "definitions" : "card definitions"}>
      <summary>{tr("How these metrics are measured", "Cómo se miden estas métricas")}</summary>
      <DefinitionList metrics={metrics} />
      {children}
    </details>
  );
}

/** One coverage line: how many of `total` items could be attributed, as a count and a share. */
export function CoverageLine({ label, part, total }: { label: string; part: number; total: number }) {
  return (
    <li>
      {label}:{" "}
      {total === 0
        ? tr("no data in this period", "sin datos en este período")
        : `${int(part)} / ${int(total)} (${pct(part / total)})`}
    </li>
  );
}

export function Coverage({ children }: { children: ReactNode }) {
  return (
    <div className="coverage">
      <h3>{tr("Data coverage", "Cobertura de datos")}</h3>
      <ul>{children}</ul>
    </div>
  );
}
