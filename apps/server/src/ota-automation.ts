// Pauses a rollout by itself, only in the channels where somebody approved it (ota-policies.ts) and only when the last
// check of that exact update proves a regression (ota-policy-decision.ts).
//
// It fails towards doing nothing: without an answer, or when anything changed while the answer was prepared, the rollout
// stays as it is and the next minute asks again. It never raises, resumes, cancels, publishes or rolls back.
import { Effect } from "effect";
import type { Audit } from "./audit.ts";
import { type DB, tx } from "./db.ts";
import { OtaProblem } from "./ota-problem.ts";
import { type OtaPolicies, settingsIdOf } from "./ota-policies.ts";
import { judgePause } from "./ota-policy-decision.ts";
import { createRollouts } from "./ota-rollouts.ts";
import { factsOf, type ReleaseAlerts } from "./release-alerts.ts";
import type { ReleaseReader } from "./release-reader.ts";
import type { RecommendationList, ReleaseRecommendations } from "./release-recommendation.ts";

/** After a report that failed, the app waits this long, so a broken one is not repeated every minute. */
const RETRY_MS = 15 * 60_000;

export const createOtaAutomation = (
  db: DB,
  {
    policies,
    recommendations,
    reader,
    releaseAlerts,
    audit,
    now,
  }: {
    policies: OtaPolicies;
    recommendations: ReleaseRecommendations;
    reader: ReleaseReader;
    releaseAlerts: ReleaseAlerts;
    audit: Audit;
    now: () => number;
  },
) => {
  const rollouts = createRollouts(db, now);
  const decided = db.prepare(
    `SELECT 1 FROM ota_policy_decisions
     WHERE app_id = ? AND update_id = ? AND rollout_revision = ? AND policy_revision = ? AND check_number = ?`,
  );
  const insert = db.prepare(
    `INSERT INTO ota_policy_decisions (app_id, update_id, rollout_revision, policy_revision, check_number, outcome,
       recommendation, reasons, facts, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const waiting = new Map<string, number>();

  /**
   * The rollouts with a check that their policy has not decided on yet. The check must have read something after the last
   * change of the rollout: whoever raised or resumed it knew what came before.
   */
  const due = (appId: string) =>
    recommendations.reviewed(appId).flatMap(({ update, plan }) => {
      if (policies.automationOf(appId, { update, plan }) !== "armed" || plan.check === 0) return [];
      const changedAt = rollouts.find(appId, update.id)?.updated_at;
      const policy = policies.find(appId, update.channel);
      if (changedAt === undefined || !policy || plan.readUntil < changedAt) return [];
      const isDecided = decided.get(appId, update.id, update.revision, policy.revision, plan.check) !== undefined;
      return isDecided ? [] : [{ update, plan, policy }];
    });

  /** Decides on what the report said, if it is still about what there is now. All of it happens, or nothing. */
  const settle = (appId: string, { settings, recommendations: answers }: RecommendationList) =>
    tx(db, () => {
      const settingsId = settingsIdOf(settings);
      // Asked again here, inside the transaction: approvals, thresholds and rollouts may have changed meanwhile.
      for (const { update, plan, policy } of due(appId)) {
        const answer = answers.find((x) => x.update?.id === update.id);
        if (!answer || answer.plan.check !== plan.check || answer.plan.readUntil !== plan.readUntil) continue;
        if (policy.settings_id !== settingsId || !reader.isCurrent(appId, answer)) continue;
        const { outcome, reasons } = judgePause(answer);
        const revision = Number(update.revision);
        const facts = factsOf(answer);
        insert.run(
          ...[appId, update.id, revision, policy.revision, plan.check, outcome, answer.action],
          ...[JSON.stringify(reasons), JSON.stringify(facts), now()],
        );
        if (outcome !== "paused") continue;
        const result = rollouts.apply(appId, update.id, { revision, status: "paused" });
        // Nothing can have changed it inside this transaction. If it ever does, undo the decision as well.
        if (result instanceof OtaProblem) throw result;
        audit.record({
          action: "ota.rollout.auto_pause",
          actor: null,
          appId,
          target: update.id,
          details: {
            channel: update.channel,
            platform: update.platform,
            runtimeVersion: update.runtime_version,
            percentage: update.percentage,
            recommendation: answer.action,
            metric: facts.metric,
            check: plan.check,
            policyRevision: policy.revision,
            approvedBy: policy.approved_by,
          },
        });
        releaseAlerts.announcePause(appId, answer);
      }
    });

  const tick = Effect.fn("ota.automation")(function* () {
    for (const appId of policies.apps()) {
      if ((waiting.get(appId) ?? 0) > now() || due(appId).length === 0) continue;
      // Until it ends well. A failure is logged by whoever calls, and the other apps wait for the next minute.
      waiting.set(appId, now() + RETRY_MS);
      settle(appId, yield* reader.read(appId));
      waiting.delete(appId);
    }
  });

  return { tick };
};
