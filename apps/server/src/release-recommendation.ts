// What to do with a release: continue, observe, investigate, pause or consider a rollback, with the evidence behind it.
//
// It reads a release comparison (release-comparison.ts), the rollout of the update and the incidents that people wrote
// down, and only ever recommends. Nothing here changes a rollout. See protocol/release-recommendation.md.
import { Effect } from "effect";
import { type DB, parse } from "./db.ts";
import { createExternalIncidents } from "./external-incidents.ts";
import { isoDay } from "./metrics-base.ts";
import { createStableUpdates, type Destination, type PublishedUpdate } from "./ota-stable.ts";
import type { createReleaseComparison, ReleaseComparison } from "./release-comparison.ts";
import type { ComparisonInput, Selector } from "./release-comparison-schemas.ts";
import { CONFIDENCE } from "./release-comparison-stats.ts";
import { type Plan, planOf } from "./release-recommendation-checks.ts";
import { decide, type Doubt } from "./release-recommendation-decision.ts";
import { evaluated, evidenceOf } from "./release-recommendation-evidence.ts";
import {
  type RecommendationInput,
  type RecommendationSettings,
  recommendationSettingsSchema,
} from "./release-recommendation-schemas.ts";
import { DAY } from "./util.ts";

const HOUR = 3_600_000;
/** How many times more sessions per person one side may have than the other. */
const EXPOSURE_GAP = 2;
/** An update seen on less than this part of what it was offered to may not be starting at all. */
const ADOPTION_GAP = 0.25;

type Release = {
  platform: string;
  /** Null when there was nothing before the candidate. */
  baseline: Selector | null;
  candidate: Selector;
  segment: ComparisonInput["segment"];
  startedAt: number;
  /** The candidate, when Pulso published it. */
  update: PublishedUpdate | null;
};

/** What makes these figures say less than they seem to. */
const doubtsOf = (data: ReleaseComparison | null, plan: Plan, settings: RecommendationSettings, hasIncident: boolean) => {
  const doubts: Doubt[] = [];
  const doubt = (when: boolean, name: Doubt) => when && doubts.push(name);
  doubt(plan.check === 0, "too_soon");
  if (data) {
    const { sides, coverage, metrics } = data;
    const { baseline, candidate } = sides;
    doubt(metrics === null, "no_overlap");
    if (metrics && candidate.window) {
      doubt(Math.min(baseline.users, candidate.users) < settings.minUsers, "few_users");
      doubt(candidate.window.to - candidate.window.from < settings.minHours * HOUR, "short_window");
      doubt(coverage.total > 0 && 1 - coverage.unknown / coverage.total < settings.minCoverage, "low_coverage");
      const { detached, unplaced } = metrics.crashes;
      const outside = (reports: number, users: number) => reports / Math.max(users, 1);
      doubt(
        settings.metrics.crashes.enabled &&
          outside(detached.candidate.users + unplaced, candidate.users) - outside(detached.baseline.users, baseline.users) >
            settings.metrics.crashes.margin,
        "hidden_crashes",
      );
      const use = candidate.sessions / Math.max(candidate.users, 1) / (baseline.sessions / Math.max(baseline.users, 1) || 1);
      doubt(use < 1 / EXPOSURE_GAP, "less_exposure");
      doubt(use > EXPOSURE_GAP, "more_exposure");
    }
    const { offered, observedShare } = candidate;
    doubt(
      offered !== null &&
        (offered.status === null || offered.status === "active" || offered.status === "completed") &&
        (observedShare ?? 0) < (offered.percentage / 100) * ADOPTION_GAP,
      "low_adoption",
    );
  }
  doubt(hasIncident, "external_incident");
  doubt(plan.over, "period_over");
  return doubts;
};

export const createReleaseRecommendations = (
  db: DB,
  {
    comparison,
    otaDir,
    now,
  }: { comparison: ReturnType<typeof createReleaseComparison>; otaDir: string | undefined; now: () => number },
) => {
  const updates = createStableUpdates(db, { dir: otaDir, now });
  const incidents = createExternalIncidents(db, now);
  const settingsRow = db.prepare("SELECT settings FROM recommendation_settings WHERE app_id = ?");

  /** Read through the validator, so settings saved by an earlier version get the defaults of the new fields. */
  const settingsOf = (appId: string): RecommendationSettings => {
    const saved = recommendationSettingsSchema.safeParse(
      parse((settingsRow.get(appId) as { settings: string } | undefined)?.settings) ?? {},
    );
    return saved.success ? saved.data : recommendationSettingsSchema.parse({});
  };
  const saveSettings = (appId: string, settings: RecommendationSettings) => {
    db.prepare(
      `INSERT INTO recommendation_settings (app_id, settings, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (app_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
    ).run(appId, JSON.stringify(settings), now());
    return settingsOf(appId);
  };

  const evaluate = Effect.fn("releases.recommend")(function* (appId: string, release: Release) {
    const settings = settingsOf(appId);
    const { platform, baseline, candidate, segment, startedAt, update } = release;
    const at = now();
    const plan = planOf(startedAt, settings.evaluationDays, at);
    const names = evaluated(settings);
    const { followUpHours, conversion, activation, metrics } = settings;
    const data =
      baseline && plan.check > 0
        ? comparison.compareAt(
            appId,
            {
              platform,
              baseline,
              candidate,
              segment,
              // Whole days. The part that counts begins when the candidate was first seen, which is after its start.
              window: { mode: "concurrent", days: 1, range: { from: isoDay(startedAt / DAY), to: isoDay(plan.readUntil / DAY) } },
              followUpHours,
              ...(conversion && metrics.conversion.enabled ? { conversion } : {}),
              ...(activation && metrics.activation.enabled ? { activation } : {}),
            },
            plan.readUntil,
            // The error is shared among the checks, then among the metrics, and each metric shares its part among its figures.
            plan.checks * Math.max(names.length, 1),
          )
        : null;
    const window = data?.sides.candidate.window ?? null;
    const known = incidents.during(appId, platform, window?.from ?? startedAt, plan.over ? plan.readUntil : at);
    const doubts: Doubt[] = [
      ...(baseline ? [] : (["no_baseline"] as const)),
      ...doubtsOf(data, plan, settings, known.length > 0),
    ];
    const smaller = data ? Math.min(data.sides.baseline.users, data.sides.candidate.users) : 0;
    const shared = data?.coverage.sharedUsers ?? 0;
    const sharedUsers = smaller > 0 ? shared / smaller : 0;
    const evidence = evidenceOf(data?.metrics ?? null, settings, shared, smaller >= settings.minUsers);
    const rollback: Destination | null = update ? yield* updates.destination(appId, update, baseline?.updateId ?? null) : null;
    const isLatest = rollback === null || !rollback.checks.some((x) => x.check === "newest" && !x.ok);
    const { action, reasons, holds } = decide({
      evidence,
      doubts,
      sharedUsers,
      maxSharedUsers: settings.maxSharedUsers,
      canPause: isLatest && (update?.status === "active" || update?.status === "paused"),
      canRollBack: rollback?.verified === true,
    });
    return {
      action,
      reasons,
      /** Why it is not a stronger one. */
      holds,
      doubts,
      platform,
      baseline,
      candidate,
      segment,
      plan,
      /** The candidate in Pulso, or null when Pulso did not publish it. */
      update: update && {
        id: update.id,
        channel: update.channel,
        runtimeVersion: update.runtime_version,
        message: update.message,
        publishedAt: update.published_at,
        /** Null when it was offered to everyone at once. */
        rollout: update.status && { status: update.status, percentage: update.percentage, revision: update.revision },
      },
      evidence,
      sides: data?.sides ?? null,
      coverage: data?.coverage ?? null,
      /** What to keep in mind, as in a comparison. */
      notes: data?.notes ?? [],
      /** The earlier update to go back to, and what was checked. Null when Pulso did not publish the candidate. */
      rollback,
      /** The ones that somebody wrote down. An empty list does not say that nothing happened. */
      incidents: known.map(({ id, title, startedAt, endedAt }) => ({ id, title, startedAt, endedAt })),
      confidence: CONFIDENCE,
    };
  });

  const ofUpdate = (appId: string, update: PublishedUpdate): Release => {
    const stable = updates.before(appId, update);
    return {
      platform: update.platform,
      baseline: stable && { updateId: stable.id },
      candidate: { updateId: update.id },
      segment: { channel: update.channel, runtimeVersion: update.runtime_version, users: "all" },
      startedAt: update.published_at,
      update,
    };
  };
  /** The updates that are being evaluated now, newest first, with their checks and without reading any event. */
  const reviewed = (appId: string) => {
    const { evaluationDays } = settingsOf(appId);
    return updates
      .recent(appId, now() - evaluationDays * DAY)
      .map((update) => ({ update, plan: planOf(update.published_at, evaluationDays, now()) }));
  };

  return {
    settings: settingsOf,
    saveSettings,
    incidents,
    reviewed,
    update: updates.get,
    /** One recommendation for each OTA update that is being rolled out, against what everyone had before. */
    list: Effect.fn("releases.recommendations")(function* (appId: string) {
      const recommendations = yield* Effect.forEach(reviewed(appId), ({ update }) => evaluate(appId, ofUpdate(appId, update)));
      return { settings: settingsOf(appId), recommendations };
    }),
    /** One recommendation for two chosen releases, or why it cannot be made. */
    recommend: Effect.fn("releases.recommendation")(function* (appId: string, input: RecommendationInput) {
      const { platform, baseline, candidate, segment, since } = input;
      const found = candidate.updateId === undefined ? null : updates.get(appId, candidate.updateId);
      const update = found?.platform === platform ? found : null;
      const startedAt = since === undefined ? update?.published_at : Date.parse(`${since}T00:00:00Z`);
      if (startedAt === undefined) return "since: say when the candidate started, unless Pulso published it as an OTA update";
      if (startedAt > now()) return "since: it has not started yet";
      return yield* evaluate(appId, { platform, baseline, candidate, segment, startedAt, update });
    }),
  };
};
export type ReleaseRecommendations = ReturnType<typeof createReleaseRecommendations>;
export type RecommendationList = Effect.Success<ReturnType<ReleaseRecommendations["list"]>>;
export type Recommendation = RecommendationList["recommendations"][number];
export type Reviewed = ReturnType<ReleaseRecommendations["reviewed"]>[number];
