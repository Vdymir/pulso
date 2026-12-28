// What a notification about a release says, in English and Spanish. It gives the figure behind the recommendation, and
// never says that the release caused it.
import type { AlertAction } from "./alert-rules.ts";
import type { Hold } from "./release-recommendation-decision.ts";
import type { MetricName } from "./release-recommendation-schemas.ts";

type Locale = "en" | "es";
type Facts = Record<string, string | number | null>;

const decimals = (locale: Locale, digits: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits });
const PLATFORM: Record<string, string> = { ios: "iOS", android: "Android" };

const TEXT = {
  en: {
    action: {
      investigate: "Look into this update",
      pause: "Pause this rollout",
      consider_rollback: "Consider a rollback",
    } satisfies Record<AlertAction, string>,
    paused: "Keep this rollout paused",
    automatic: "Pulso paused this rollout",
    update: (platform: string, id: string, channel: string, runtime: string) =>
      `${platform} update ${id} (${channel}, runtime ${runtime})`,
    offered: (percentage: number) => `offered to ${percentage}% of installations`,
    everyone: "offered to everyone",
    metric: {
      crashes: "People with a crash",
      errors: "People with another error",
      startup: "App start",
      screens: "Screen",
      http: "Request",
      conversion: "Conversion",
      activation: "Activation",
      purchases: "People with a first payment",
    } satisfies Record<MetricName, string>,
    versus: (candidate: string, baseline: string, n: string, m: string) =>
      `${candidate} against ${baseline} in the earlier update (${n} and ${m} people)`,
    difference: (value: string, low: string, high: string) => `Difference: ${value}, between ${low} and ${high}`,
    early: "Few people so far, but both ranges are already far apart",
    points: "points",
    others: (n: number) => (n === 1 ? "1 more metric got worse" : `${n} more metrics got worse`),
    hold: {
      external_incident: (incident: string) => `An incident outside the app may explain it: ${incident}`,
      shared_users: () => "Most people ran both updates, which distorts what they do",
      no_rollback: () => "No earlier update could be verified to go back to",
      nothing_to_pause: () => "It has no open rollout to pause",
      low_coverage: () => "Many records do not say which update they ran",
      more_exposure: () => "People used this update much more than the earlier one",
    } satisfies Partial<Record<Hold, (incident: string) => string>>,
    rollback: (id: string) => `Verified update to go back to: ${id}`,
    footer: "This is a difference, not its cause. Pulso changed nothing: the decision is yours.",
    automaticFooter:
      "This is a difference, not its cause. The policy of the channel allows this pause. Whether to resume, cancel or roll back is your decision.",
  },
  es: {
    action: {
      investigate: "Investiga esta actualización",
      pause: "Pausa esta distribución",
      consider_rollback: "Considera volver atrás",
    } satisfies Record<AlertAction, string>,
    paused: "Mantén esta distribución en pausa",
    automatic: "Pulso pausó esta distribución",
    update: (platform: string, id: string, channel: string, runtime: string) =>
      `Actualización de ${platform} ${id} (${channel}, runtime ${runtime})`,
    offered: (percentage: number) => `se ofrece al ${percentage}\u00a0% de las instalaciones`,
    everyone: "se ofrece a todos",
    metric: {
      crashes: "Personas con un cierre",
      errors: "Personas con otro error",
      startup: "Arranque de la app",
      screens: "Pantalla",
      http: "Petición",
      conversion: "Conversión",
      activation: "Activación",
      purchases: "Personas con un primer pago",
    } satisfies Record<MetricName, string>,
    versus: (candidate: string, baseline: string, n: string, m: string) =>
      `${candidate} frente a ${baseline} en la actualización anterior (${n} y ${m} personas)`,
    difference: (value: string, low: string, high: string) => `Diferencia: ${value}, entre ${low} y ${high}`,
    early: "Hay pocas personas todavía, pero los dos rangos ya están muy separados",
    points: "puntos",
    others: (n: number) => (n === 1 ? "Empeora 1 métrica más" : `Empeoran ${n} métricas más`),
    hold: {
      external_incident: (incident: string) => `Una incidencia externa a la app puede explicarlo: ${incident}`,
      shared_users: () => "La mayoría usó las dos actualizaciones, lo que distorsiona lo que hacen",
      no_rollback: () => "No se pudo verificar ninguna actualización anterior a la que volver",
      nothing_to_pause: () => "No tiene una distribución abierta que pausar",
      low_coverage: () => "Muchos registros no dicen qué actualización usaban",
      more_exposure: () => "Esta actualización se usó mucho más que la anterior",
    } satisfies Partial<Record<Hold, (incident: string) => string>>,
    rollback: (id: string) => `Actualización verificada a la que volver: ${id}`,
    footer: "Es una diferencia, no su causa. Pulso no ha cambiado nada: la decisión es tuya.",
    automaticFooter:
      "Es una diferencia, no su causa. La política del canal permite esta pausa. Reanudar, cancelar o volver atrás es decisión tuya.",
  },
} as const;

export const describeRelease = (app: string, f: Facts, locale: Locale) => {
  const t = TEXT[locale];
  const text = (key: string) => String(f[key] ?? "?");
  const isShare = f.unit === "share";
  const value = (n: number) =>
    isShare
      ? `${decimals(locale, 2).format(n * 100)}${locale === "es" ? "\u00a0" : ""}%`
      : `${decimals(locale, 0).format(n)}\u00a0ms`;
  const change = (n: number) => {
    const amount = isShare ? `${decimals(locale, 2).format(n * 100)} ${t.points}` : value(n);
    return n > 0 ? `+${amount}` : amount;
  };
  const count = (key: string) => decimals(locale, 0).format(Number(f[key] ?? 0));

  const action = f.action as AlertAction;
  // Older notifications have no `automatic`.
  const isAutomatic = Boolean(f.automatic);
  const heading = isAutomatic ? t.automatic : action === "pause" && f.rolloutStatus === "paused" ? t.paused : t.action[action];
  const platform = PLATFORM[text("platform")] ?? text("platform");
  const offered = f.percentage === null ? t.everyone : t.offered(Number(f.percentage));
  const lines = [`${t.update(platform, text("updateId"), text("channel"), text("runtimeVersion"))}, ${offered}`];
  if (f.metric !== null) {
    const name = [t.metric[f.metric as MetricName], f.item, f.percentile].filter(Boolean).join(" ");
    const [candidate, baseline] = [f.candidate, f.baseline];
    lines.push(
      candidate === null || baseline === null
        ? name
        : `${name}: ${t.versus(value(Number(candidate)), value(Number(baseline)), count("candidateUsers"), count("baselineUsers"))}`,
    );
    if (f.verdict === "early_sign") lines.push(t.early);
    else if (f.difference !== null)
      lines.push(t.difference(change(Number(f.difference)), change(Number(f.low)), change(Number(f.high))));
  }
  if (Number(f.otherSignals) > 0) lines.push(t.others(Number(f.otherSignals)));
  const holds: Partial<Record<string, (incident: string) => string>> = t.hold;
  for (const hold of String(f.holds ?? "").split(",")) {
    const line = holds[hold]?.(text("incident"));
    if (line) lines.push(line);
  }
  // Known, although it changed nothing about this recommendation.
  if (f.incident !== null && !String(f.holds ?? "").includes("external_incident"))
    lines.push(t.hold.external_incident(text("incident")));
  if (f.rollbackTo !== null && action === "consider_rollback") lines.push(t.rollback(text("rollbackTo")));
  lines.push(isAutomatic ? t.automaticFooter : t.footer);
  return { title: `[${app}] ${heading}`, lines };
};
