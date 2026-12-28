// What Pulso may do by itself with the rollouts of a channel: nothing, until somebody who manages the app approves
// automatic pauses, and nothing again as soon as anyone who can change rollouts revokes it.
//
// An approval is for the thresholds that were on screen. When they change it stops counting, because it would now pause
// for reasons that nobody approved. See protocol/ota-policies.md.
import { type DB, parse, tx } from "./db.ts";
import type { OtaPolicyApproval, PolicyMode } from "./ota-policy-schemas.ts";
import { OtaProblem } from "./ota-problem.ts";
import type { Verdict } from "./ota-policy-decision.ts";
import { evaluated } from "./release-recommendation-evidence.ts";
import type { RecommendationSettings } from "./release-recommendation-schemas.ts";
import type { ReleaseRecommendations, Reviewed } from "./release-recommendation.ts";
import { sha256 } from "./util.ts";

/** Most decisions in one answer, the newest ones. */
export const MAX_DECISIONS = 50;

/** Names the thresholds of an app. The settings come from their validator, so equal ones are always written the same. */
export const settingsIdOf = (settings: RecommendationSettings) => sha256(JSON.stringify(settings)).slice(0, 16);

/** The metrics that can lead to a pause. */
export const pausingMetrics = (settings: RecommendationSettings) =>
  evaluated(settings).filter((name) => settings.metrics[name].action !== "investigate");

type PolicyRow = {
  app_id: string;
  channel: string;
  mode: PolicyMode;
  revision: number;
  settings_id: string;
  approved_by: string;
  approved_at: number;
  revoked_by: string | null;
  revoked_at: number | null;
};
type DecisionRow = {
  update_id: string;
  channel: string;
  platform: string;
  runtime_version: string;
  rollout_revision: number;
  policy_revision: number;
  check_number: number;
  outcome: Verdict["outcome"];
  recommendation: string;
  reasons: string;
  facts: string;
  decided_at: number;
};

/** Whether Pulso may pause a rollout, or why not. Only `armed` can lead to a pause. */
export type Automation =
  | "manual" // Nobody approved it for the channel, or it was revoked.
  | "needs_approval" // The thresholds changed after the approval.
  | "already_paused" // A policy paused this update once. What happens next is for people.
  | "not_active" // The rollout is paused.
  | "not_evaluated" // Its evaluation is over, or a newer update took its place.
  | "armed";

export const createPolicies = (
  db: DB,
  { recommendations, now }: { recommendations: ReleaseRecommendations; now: () => number },
) => {
  const all = db.prepare("SELECT * FROM ota_policies WHERE app_id = ? ORDER BY channel");
  const one = db.prepare("SELECT * FROM ota_policies WHERE app_id = ? AND channel = ?");
  const approving = db.prepare("SELECT DISTINCT app_id FROM ota_policies WHERE mode = 'auto_pause' ORDER BY app_id");
  const paused = db.prepare("SELECT 1 FROM ota_policy_decisions WHERE app_id = ? AND update_id = ? AND outcome = 'paused'");
  const decided = db.prepare(
    `SELECT d.*, u.channel, u.platform, u.runtime_version FROM ota_policy_decisions d
     JOIN ota_updates u ON u.app_id = d.app_id AND u.id = d.update_id
     WHERE d.app_id = ?1 AND (?2 IS NULL OR d.update_id = LOWER(?2)) ORDER BY d.id DESC LIMIT ${MAX_DECISIONS}`,
  );
  const find = (appId: string, channel: string) => (one.get(appId, channel) as PolicyRow | undefined) ?? null;
  const currentId = (appId: string) => settingsIdOf(recommendations.settings(appId));

  const describe = (row: PolicyRow, settingsId: string) => ({
    channel: row.channel,
    mode: row.mode,
    /** Whether the approval counts now. */
    inEffect: row.mode === "auto_pause" && row.settings_id === settingsId,
    /** Grows with every approval and revocation. An approval must name the one it was decided on. */
    revision: row.revision,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    revokedBy: row.revoked_by,
    revokedAt: row.revoked_at,
  });

  const automationOf = (appId: string, { update, plan }: Reviewed, settingsId = currentId(appId)): Automation => {
    const policy = find(appId, update.channel);
    if (policy?.mode !== "auto_pause") return "manual";
    if (policy.settings_id !== settingsId) return "needs_approval";
    if (paused.get(appId, update.id)) return "already_paused";
    if (update.status !== "active") return "not_active";
    return plan.over ? "not_evaluated" : "armed";
  };

  return {
    find,
    automationOf,
    /** The apps with a channel where Pulso may pause. */
    apps: () => (approving.all() as { app_id: string }[]).map((x) => x.app_id),

    /** What is authorized, on which thresholds, and what it means for each open rollout. */
    describe: (appId: string) => {
      const settings = recommendations.settings(appId);
      const settingsId = settingsIdOf(settings);
      return {
        settingsId,
        metrics: pausingMetrics(settings),
        policies: (all.all(appId) as PolicyRow[]).map((row) => describe(row, settingsId)),
        rollouts: recommendations.reviewed(appId).flatMap(({ update, plan }) =>
          update.status === "active" || update.status === "paused"
            ? [
                {
                  updateId: update.id,
                  channel: update.channel,
                  platform: update.platform,
                  runtimeVersion: update.runtime_version,
                  status: update.status,
                  percentage: update.percentage,
                  revision: update.revision,
                  automation: automationOf(appId, { update, plan }, settingsId),
                  nextCheckAt: plan.nextAt,
                },
              ]
            : [],
        ),
      };
    },

    decisions: (appId: string, updateId: string | null) =>
      (decided.all(appId, updateId) as DecisionRow[]).map((row) => ({
        updateId: row.update_id,
        channel: row.channel,
        platform: row.platform,
        runtimeVersion: row.runtime_version,
        outcome: row.outcome,
        recommendation: row.recommendation,
        reasons: parse<string[]>(row.reasons) ?? [],
        /** The main figure and its interval, as an alert about the release has them. */
        facts: parse<Record<string, string | number | null>>(row.facts) ?? {},
        check: row.check_number,
        rolloutRevision: row.rollout_revision,
        policyRevision: row.policy_revision,
        decidedAt: row.decided_at,
      })),

    /** Authorizes automatic pauses in a channel. Asking for what already is changes nothing, so it can be repeated. */
    approve: (appId: string, channel: string, { revision, settingsId }: OtaPolicyApproval, by: string) =>
      tx(db, () => {
        const refuse = (error: string) => new OtaProblem({ status: 409, error });
        const settings = recommendations.settings(appId);
        const current = settingsIdOf(settings);
        if (settingsId !== current)
          return refuse("The thresholds of the recommendations changed meanwhile. Look at them and approve again");
        const row = find(appId, channel);
        if (row?.mode === "auto_pause" && row.settings_id === current) return { changed: false, policy: describe(row, current) };
        if (revision !== (row?.revision ?? 0))
          return refuse(`The policy changed meanwhile: it is at revision ${row?.revision ?? 0}. Look at it again`);
        if (pausingMetrics(settings).length === 0)
          return refuse("No metric can lead to a pause with these thresholds, so there is nothing to approve");
        db.prepare(
          `INSERT INTO ota_policies (app_id, channel, mode, revision, settings_id, approved_by, approved_at)
           VALUES (?, ?, 'auto_pause', 1, ?, ?, ?)
           ON CONFLICT (app_id, channel) DO UPDATE SET mode = excluded.mode, revision = ota_policies.revision + 1,
             settings_id = excluded.settings_id, approved_by = excluded.approved_by, approved_at = excluded.approved_at,
             revoked_by = NULL, revoked_at = NULL`,
        ).run(appId, channel, current, by, now());
        return { changed: true, policy: describe(find(appId, channel)!, current) };
      }),

    /** Goes back to manual. It asks for no revision: taking a permission away always wins. Null without a policy. */
    revoke: (appId: string, channel: string, by: string) =>
      tx(db, () => {
        const row = find(appId, channel);
        if (!row) return null;
        const changed = row.mode !== "manual";
        if (changed)
          db.prepare(
            `UPDATE ota_policies SET mode = 'manual', revision = revision + 1, revoked_by = ?, revoked_at = ?
             WHERE app_id = ? AND channel = ?`,
          ).run(by, now(), appId, channel);
        return { changed, policy: describe(find(appId, channel)!, currentId(appId)) };
      }),
  };
};
export type OtaPolicies = ReturnType<typeof createPolicies>;
