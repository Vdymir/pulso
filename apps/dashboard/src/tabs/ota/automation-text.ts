// The words of the rollout policies: what is authorized, what it means for each rollout and what Pulso decided.
import type { OtaPolicy, OtaPolicyDecision } from "../../api.ts";
import { date } from "../../format.ts";
import type { Urgency } from "../../level.tsx";
import { decimal, tr } from "../../locale.ts";
import { actionOf, metricName } from "../releases/advice-text.ts";

export const policyState = (policy: OtaPolicy | undefined): { label: string; level: Urgency; text: string } => {
  if (!policy || policy.mode === "manual")
    return {
      label: tr("Manual", "Manual"),
      level: "quiet",
      text: policy?.revokedAt
        ? tr(
            `${policy.revokedBy} revoked it on ${date(policy.revokedAt)}`,
            `${policy.revokedBy} lo revocó el ${date(policy.revokedAt)}`,
          )
        : tr("Pulso only recommends", "Pulso solo recomienda"),
    };
  const approved = tr(
    `${policy.approvedBy} approved it on ${date(policy.approvedAt)}`,
    `${policy.approvedBy} lo aprobó el ${date(policy.approvedAt)}`,
  );
  return policy.inEffect
    ? { label: tr("Automatic pause", "Pausa automática"), level: "ok", text: approved }
    : {
        label: tr("Needs a new approval", "Necesita otra aprobación"),
        level: "watch",
        text: tr(
          `${approved}, and the thresholds changed since. Pulso pauses nothing meanwhile`,
          `${approved}, y los umbrales han cambiado desde entonces. Mientras tanto, Pulso no pausa nada`,
        ),
      };
};

const AUTOMATION: Record<string, string> = {
  manual: tr("Only you can pause it", "Solo tú puedes pausarla"),
  needs_approval: tr("Waiting for a new approval", "A la espera de otra aprobación"),
  already_paused: tr(
    "Pulso already paused this update once, and will not do it again",
    "Pulso ya pausó esta actualización una vez y no volverá a hacerlo",
  ),
  not_active: tr("Already paused", "Ya está en pausa"),
  not_evaluated: tr("Its evaluation is over, so only you can pause it", "Su evaluación terminó, así que solo tú puedes pausarla"),
  armed: tr("Pulso may pause it", "Pulso puede pausarla"),
};
export const automationText = (code: string) => (Object.hasOwn(AUTOMATION, code) ? (AUTOMATION[code] as string) : code);

const REASONS: Record<string, string> = {
  not_recommended: tr(
    "there is no proven regression that calls for a pause",
    "no hay un empeoramiento demostrado que pida pausar",
  ),
  external_incident: tr("an incident outside the app may explain it", "una incidencia externa a la app puede explicarlo"),
  low_coverage: tr("many records do not say which update they ran", "muchos registros no dicen qué actualización usaban"),
  more_exposure: tr(
    "people used this update much more than the earlier one",
    "esta actualización se usó mucho más que la anterior",
  ),
  period_over: tr("the evaluation was over", "la evaluación había terminado"),
};

/** The figure behind a decision, such as "People with a crash: 5.00% against 1.00%". */
const figure = ({ facts }: OtaPolicyDecision) => {
  const { metric, unit, candidate, baseline, item, percentile } = facts;
  if (typeof metric !== "string" || typeof candidate !== "number" || typeof baseline !== "number") return null;
  const value = (n: number) => (unit === "share" ? `${decimal(n * 100, 2)}${tr("%", " %")}` : `${decimal(n, 0)} ms`);
  const name = [metricName(metric), item, percentile].filter(Boolean).join(" ");
  return tr(
    `${name}: ${value(candidate)} against ${value(baseline)}`,
    `${name}: ${value(candidate)} frente a ${value(baseline)}`,
  );
};

export const decisionText = (decision: OtaPolicyDecision) => {
  if (decision.outcome === "paused") {
    const shown = figure(decision);
    return shown ? `${tr("Paused by Pulso", "Pausada por Pulso")}. ${shown}` : tr("Paused by Pulso", "Pausada por Pulso");
  }
  const why = decision.reasons.map((code) => (Object.hasOwn(REASONS, code) ? (REASONS[code] as string) : code)).join(", ");
  const { label } = actionOf(decision.recommendation);
  return tr(`Left as it was (${label}): ${why}`, `Se dejó como estaba (${label}): ${why}`);
};
