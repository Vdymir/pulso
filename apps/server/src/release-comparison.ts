// Two releases side by side: what changed between the people seen running one and the people seen running the other.
//
// It describes a difference and never its cause. Nobody is assigned a release at random: people who update early, new
// installations and the days of each release differ too. See protocol/release-comparison.md.
import { type DB, snapshot } from "./db.ts";
import { ratio } from "./metrics-base.ts";
import {
  type Both,
  both,
  type Cohort,
  comparisonOptions,
  createCohortReader,
  newCohorts,
  passesOf,
  type Records,
  requested,
  SIDES,
  type SideName,
  type Span,
} from "./release-comparison-cohorts.ts";
import { activation, type Context, conversion, funnel, purchases, stability } from "./release-comparison-metrics.ts";
import { http, screens, startup } from "./release-comparison-performance.ts";
import type { ComparisonInput } from "./release-comparison-schemas.ts";
import { CONFIDENCE, MIN_CHANGE, MIN_MEASURED_USERS, MIN_USERS } from "./release-comparison-stats.ts";
import { DAY } from "./util.ts";

/** What to keep in mind when reading a comparison. */
export type Note =
  | "no_overlap" // They were never seen in the same period.
  | "historical" // Each side has its own days, so anything that changed between them is in the difference.
  | "different_lengths" // One of the periods is longer.
  | "under_a_week" // Some days of the week are missing.
  | "shared_users" // Many people ran both.
  | "new_user_mix" // One side has clearly more new users.
  | "mixed_updates" // A side has several OTA updates.
  | "unknown_records" // Many records do not say what they ran.
  | "detached_fatals" // Some crashes are in no rate.
  | "unattributed_purchases" // Some purchases are in no rate.
  | "sampled"; // Only the newest measurements were read.

const SHARED = 0.1;
const NEW_USER_GAP = 0.1;
const UNKNOWN_RECORDS = 0.05;

type OfferRow = { status: string | null; percentage: number | null };

export const createReleaseComparison = (db: DB, now: () => number) => {
  const offer = db.prepare(
    `SELECT r.status, r.percentage FROM ota_updates u
     LEFT JOIN ota_rollouts r ON r.app_id = u.app_id AND r.update_id = u.id
     WHERE u.app_id = ? AND u.id = LOWER(?) AND u.platform = ?`,
  );

  const report = (appId: string, input: ComparisonInput, at: number, family = 1) => {
    const reader = createCohortReader(db, appId, input);
    const asked = requested(input, at);
    const seen = both((side) => reader.seen(side, asked[side]));
    const isConcurrent = input.window.mode === "concurrent";
    /** The part of the period in which both were seen. */
    const overlap = (): Span | null => {
      if (!seen.baseline || !seen.candidate) return null;
      const span = {
        from: Math.max(seen.baseline.from, seen.candidate.from),
        to: Math.min(seen.baseline.to, seen.candidate.to),
      };
      return span.from <= span.to ? span : null;
    };
    const shared = isConcurrent ? overlap() : null;
    const windows: Both<Span> | null = !isConcurrent ? asked : shared && { baseline: shared, candidate: shared };

    const cohorts = newCohorts();
    const observed = both(() => new Set<string>());
    const records: Records = { total: 0, compared: 0, unknown: 0, withoutUser: 0 };
    const passes = windows ? passesOf(windows) : [];
    for (const pass of passes) {
      const people = new Set<string>();
      reader.read(pass, cohorts, people, records);
      for (const side of pass.sides) observed[side] = people;
    }
    const context: Context = { appId, input, reader, passes, cohorts, windows: windows ?? asked, now: at, family };
    const metrics = windows && {
      ...stability(context),
      startup: startup(context),
      screens: screens(context),
      http: http(context),
      purchases: purchases(context),
      conversion: input.conversion ? conversion(context, input.conversion) : null,
      activation: input.activation ? activation(context, input.activation) : null,
      funnel: input.funnel ? funnel(context, input.funnel) : null,
    };

    const describe = (side: SideName) => {
      const cohort: Cohort = cohorts[side];
      const { updateId } = input[side];
      const row = updateId === undefined ? undefined : (offer.get(appId, updateId, input.platform) as OfferRow | undefined);
      return {
        selector: input[side],
        requested: asked[side],
        /** The days that were compared, or null when there were none in common. */
        window: windows?.[side] ?? null,
        firstSeen: seen[side]?.from ?? null,
        lastSeen: seen[side]?.to ?? null,
        users: cohort.entries.size,
        newUsers: cohort.newUsers,
        sessions: cohort.sessions + cohort.mixedSessions,
        /** Share of the people seen on the platform in that window. It is who ran it, not who it was offered to. */
        observedShare: ratio(cohort.entries.size, observed[side].size),
        updates: cohort.updates,
        /** What the rollout of the update offers now, or null when Pulso did not publish it. */
        offered: row ? { percentage: row.percentage ?? 100, status: row.status } : null,
      };
    };
    const sides = both(describe);
    let sharedUsers = 0;
    for (const user of cohorts.baseline.entries.keys()) if (cohorts.candidate.entries.has(user)) sharedUsers++;

    const notes: Note[] = [];
    const note = (when: boolean, name: Note) => when && notes.push(name);
    note(isConcurrent && !windows, "no_overlap");
    note(!isConcurrent, "historical");
    if (windows && metrics) {
      const days = both((side) => (windows[side].to - windows[side].from) / DAY);
      const fewest = Math.min(sides.baseline.users, sides.candidate.users);
      const fresh = both((side) => sides[side].newUsers / (sides[side].users || 1));
      note(Math.abs(days.baseline - days.candidate) > 0.5, "different_lengths");
      note(Math.min(days.baseline, days.candidate) < 6.5, "under_a_week");
      note(fewest > 0 && sharedUsers / fewest > SHARED, "shared_users");
      note(fewest > 0 && Math.abs(fresh.baseline - fresh.candidate) > NEW_USER_GAP, "new_user_mix");
      note(
        SIDES.some((side) => input[side].updateId === undefined && sides[side].updates > 1),
        "mixed_updates",
      );
      note(records.unknown > records.total * UNKNOWN_RECORDS, "unknown_records");
      const { detached, unplaced } = metrics.crashes;
      note(detached.baseline.reports + detached.candidate.reports + unplaced > 0, "detached_fatals");
      note(metrics.purchases.unattributed > 0, "unattributed_purchases");
      note(metrics.startup.sampled || metrics.screens.sampled || metrics.http.sampled, "sampled");
    }

    return {
      platform: input.platform,
      mode: input.window.mode,
      segment: input.segment,
      followUpHours: input.followUpHours,
      confidence: CONFIDENCE,
      thresholds: { minUsers: MIN_USERS, minMeasuredUsers: MIN_MEASURED_USERS, minChange: MIN_CHANGE },
      sides,
      coverage: { ...records, sharedUsers },
      notes,
      metrics,
    };
  };

  return {
    /** Every figure is read from the same moment of the database. */
    compare: (appId: string, input: ComparisonInput) => snapshot(db, () => report(appId, input, now())),
    /**
     * The same as it was at an earlier moment. Every interval is wider, as if it were one of `family` comparisons that
     * must hold together.
     */
    compareAt: (appId: string, input: ComparisonInput, at: number, family: number) =>
      snapshot(db, () => report(appId, input, at, family)),
    /** Whether a period of the request is still to come. */
    startsLater: (input: ComparisonInput) => {
      const at = now();
      return SIDES.some((side) => requested(input, at)[side].from > at);
    },
    options: (appId: string, span: Span) => comparisonOptions(db, appId, span),
  };
};
export type ReleaseComparison = ReturnType<ReturnType<typeof createReleaseComparison>["compare"]>;
