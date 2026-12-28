// Notifies about the recommendations for OTA updates that are being rolled out, through the alert rules of the app.
//
// Each check of an update is evaluated once, by a query worker. A rule notifies the first time that an update reaches
// each action, and only while they get more urgent, so an update never sends more than one notification per action.
import { Effect } from "effect";
import type { Alerts } from "./alerts.ts";
import { ALERT_ACTIONS, type AlertAction, type RuleRow } from "./alert-rules.ts";
import type { Notification } from "./alert-text.ts";
import type { Config } from "./config.ts";
import { type DB, parse, tx } from "./db.ts";
import { type Action, severity } from "./release-recommendation-decision.ts";
import type { Finding, MetricEvidence } from "./release-recommendation-evidence.ts";
import { CHECK_DELAY_MS } from "./release-recommendation-checks.ts";
import type { Recommendation, ReleaseRecommendations } from "./release-recommendation.ts";

const LIST = "/api/apps/:appId/release-recommendations";
/** After a report that failed, the app waits this long, so a broken one is not repeated every minute. */
const RETRY_MS = 15 * 60_000;

const isAlert = (action: Action): action is AlertAction => (ALERT_ACTIONS as readonly Action[]).includes(action);

/** The figure that says the most about the metric that decided. */
const mainFigure = ({ findings, verdict }: MetricEvidence): Finding | undefined => findings.find((x) => x.verdict === verdict);

export const factsOf = (r: Recommendation): Record<string, string | number | null> => {
  const signals = r.reasons.flatMap((x) => (x.code === "signal" ? [x] : []));
  const [first] = signals;
  const metric = first && r.evidence.find((e) => e.metric === first.metric);
  const figure = metric && mainFigure(metric);
  return {
    action: r.action,
    updateId: r.update?.id ?? null,
    platform: r.platform,
    channel: r.update?.channel ?? null,
    runtimeVersion: r.update?.runtimeVersion ?? null,
    rolloutStatus: r.update?.rollout?.status ?? null,
    percentage: r.update?.rollout?.percentage ?? null,
    baselineId: r.baseline?.updateId ?? null,
    metric: metric?.metric ?? null,
    verdict: metric?.verdict ?? null,
    item: figure?.item ?? null,
    percentile: figure?.percentile ?? null,
    unit: metric?.unit ?? null,
    baseline: figure?.baseline?.value ?? null,
    candidate: figure?.candidate?.value ?? null,
    difference: figure?.difference?.value ?? null,
    low: figure?.difference?.low ?? null,
    high: figure?.difference?.high ?? null,
    baselineUsers: figure?.users.baseline ?? null,
    candidateUsers: figure?.users.candidate ?? null,
    otherSignals: Math.max(signals.length - 1, 0),
    holds: r.holds.join(",") || null,
    incident: r.incidents[0]?.title ?? null,
    rollbackTo: r.rollback?.verified ? r.rollback.updateId : null,
    readUntil: r.plan.readUntil,
  };
};

export const createReleaseAlerts = (
  db: DB,
  {
    alerts,
    recommendations,
    config,
    now,
  }: {
    alerts: Alerts;
    recommendations: ReleaseRecommendations;
    config: Pick<Config, "publicUrl" | "queries">;
    now: () => number;
  },
) => {
  const rules = db.prepare("SELECT * FROM alert_rules WHERE kind = 'release' AND enabled = 1 ORDER BY app_id, created_at");
  const rule = db.prepare("SELECT * FROM alert_rules WHERE id = ? AND kind = 'release' AND enabled = 1");
  const evaluated = db.prepare(
    "UPDATE alert_rules SET last_evaluated_at = ?, state = ?, last_fired_at = COALESCE(?, last_fired_at) WHERE id = ?",
  );
  const notified = db.prepare("SELECT 1 FROM alert_deliveries WHERE rule_id = ? AND dedup_key = ? LIMIT 1");
  const waiting = new Map<string, number>();

  const read = Effect.fn("releases.read")(function* (appId: string) {
    const { queries, publicUrl } = config;
    if (!queries) return (yield* recommendations.list(appId)).recommendations;
    const path = LIST.replace(":appId", encodeURIComponent(appId));
    const answer = yield* Effect.promise((signal) =>
      queries.run(
        {
          method: "GET",
          route: LIST,
          url: new URL(path, publicUrl).href,
          params: { appId },
          principal: null,
          body: new Uint8Array(),
        },
        signal,
      ),
    );
    if (answer.status !== 200) return yield* Effect.die(new Error(`The recommendations answered ${answer.status}`));
    const body = parse<{ recommendations: Recommendation[] }>(new TextDecoder().decode(answer.body));
    return body?.recommendations ?? [];
  });

  const keyOf = (updateId: string, action: Action) => `release:${updateId}:${action}`;
  /** Whether the rule already said this about the update, or something more urgent. */
  const alreadyTold = (ruleId: string, updateId: string, action: AlertAction) =>
    ALERT_ACTIONS.some((x) => severity(x) >= severity(action) && notified.get(ruleId, `${ruleId}:${keyOf(updateId, x)}`));

  /** While the report ran, somebody may have changed the rollout, and then it speaks of something else. */
  const isCurrent = (appId: string, { update }: Recommendation) => {
    if (!update) return false;
    const stored = recommendations.update(appId, update.id);
    return (stored?.revision ?? null) === (update.rollout?.revision ?? null);
  };

  const settle = (appId: string, ruleIds: string[], answers: Recommendation[]) =>
    tx(db, () => {
      const at = now();
      for (const id of ruleIds) {
        // The rule may have been edited or deleted meanwhile.
        const row = rule.get(id) as RuleRow | undefined;
        if (!row) continue;
        const least = severity(row.min_action ?? "investigate");
        let firing = false;
        let sent = false;
        for (const answer of answers) {
          const { action, update, plan } = answer;
          if (!update || !isAlert(action) || severity(action) < least || plan.over || !isCurrent(appId, answer)) continue;
          firing = true;
          if (alreadyTold(id, update.id, action)) continue;
          const n: Notification = {
            kind: "release",
            app: alerts.appOf(appId),
            facts: factsOf(answer),
            url: `${config.publicUrl.replace(/\/+$/, "")}/#/apps/${encodeURIComponent(appId)}/releases/recommendations`,
            at,
          };
          sent = alerts.enqueue(appId, id, parse<string[]>(row.destinations) ?? [], keyOf(update.id, action), n) > 0 || sent;
        }
        evaluated.run(at, firing ? "firing" : "ok", sent ? at : null, id);
      }
    });

  /** Evaluates the updates with a check that no rule of their app has seen yet. */
  const tick = Effect.fn("releases.tick")(function* () {
    const byApp = new Map<string, RuleRow[]>();
    for (const row of rules.all() as RuleRow[]) byApp.set(row.app_id, [...(byApp.get(row.app_id) ?? []), row]);
    for (const [appId, own] of byApp) {
      if ((waiting.get(appId) ?? 0) > now()) continue;
      const newest = Math.max(
        0,
        ...recommendations.plans(appId).flatMap((plan) => (plan.check > 0 ? [plan.readUntil + CHECK_DELAY_MS] : [])),
      );
      const due = own.filter((r) => (r.last_evaluated_at ?? 0) < newest);
      if (due.length === 0) continue;
      // Until it ends well. A failure is logged by whoever calls, and the other apps wait for the next minute.
      waiting.set(appId, now() + RETRY_MS);
      const answers = yield* read(appId);
      settle(
        appId,
        due.map((r) => r.id),
        answers,
      );
      waiting.delete(appId);
    }
  });

  return { tick };
};
