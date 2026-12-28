// The figures of a release comparison, read over the users that release-comparison-cohorts.ts found on each side.
import type { z } from "zod";
import { parse } from "./db.ts";
import { type funnelStepSchema, matchesFilter } from "./explore.ts";
import { furthestAttempt } from "./funnel.ts";
import { ratio, type Row } from "./metrics-base.ts";
import {
  type Both,
  both,
  type Cohort,
  type CohortReader,
  isUnknown,
  type Pass,
  placeOf,
  type SideName,
  sideOf,
  SIDES,
  type Span,
} from "./release-comparison-cohorts.ts";
import type { ComparisonInput } from "./release-comparison-schemas.ts";
import { compareShares, MIN_USERS, type Reason, type Share } from "./release-comparison-stats.ts";
import { join, raw, sql } from "./sql.ts";

const HOUR = 3_600_000;
/** First payments. Renewals are charged by the store whatever the app does, and trials cost nothing yet. */
const PURCHASES = ["INITIAL_PURCHASE", "NON_RENEWING_PURCHASE"];
/** Where each store can sell. A purchase in another place was not made with this build. */
const STORES: Record<string, readonly string[]> = {
  APP_STORE: ["ios", "ipados", "tvos", "watchos", "visionos"],
  MAC_APP_STORE: ["macos"],
  PLAY_STORE: ["android"],
  AMAZON: ["android"],
};

type EventStep = z.output<typeof funnelStepSchema>;
const nameOf = (step: EventStep) => (typeof step === "string" ? step : step.event);
const whereOf = (step: EventStep) => (typeof step === "string" ? [] : step.where);
const matches = (step: EventStep, row: { name: unknown; props: unknown }) => {
  if (row.name !== nameOf(step)) return false;
  const where = whereOf(step);
  if (where.length === 0) return true;
  const props = parse<Record<string, unknown>>(row.props);
  return where.every((filter) => matchesFilter(props, filter));
};

export interface Context {
  appId: string;
  input: ComparisonInput;
  reader: CohortReader;
  passes: Pass[];
  cohorts: Both<Cohort>;
  windows: Both<Span>;
  now: number;
  /** How many comparisons are read together with each one of these, itself included. It makes the intervals wider. */
  family: number;
}

const shares = (users: Both<number>, counted: Both<Set<string>>): Both<Share> =>
  both((side) => ({ users: users[side], count: counted[side].size }));
const sizes = (sets: Both<{ size: number }>) => both((side) => sets[side].size);

// ───────── Crashes and errors ─────────

export const stability = ({ appId, input, reader, passes, cohorts, now, family }: Context) => {
  const crashed = both(() => new Set<string>());
  const errored = both(() => new Set<string>());
  const reports = both(() => 0);
  const detached = both(() => ({ reports: 0, users: new Set<string>() }));
  const outside = both(() => 0);
  let unplacedFatal = 0;
  for (const pass of passes) {
    const rows = reader.each(
      sql`SELECT user_key, place, fatal, linked, COUNT(*) n FROM (
            SELECT user_key, fatal, ${placeOf(input, pass.sides)} place,
              EXISTS (SELECT 1 FROM sessions s WHERE s.app_id = errors.app_id AND s.id = errors.session_id) linked
            FROM errors WHERE ${reader.during(pass)} AND ${reader.platform}
          ) GROUP BY user_key, place, fatal, linked`,
    );
    for (const row of rows) {
      const side = sideOf(row.place);
      const n = Number(row.n);
      const fatal = Number(row.fatal) === 1;
      if (!side) {
        if (fatal && isUnknown(row.place)) unplacedFatal += n;
        continue;
      }
      const user = row.user_key === null ? null : String(row.user_key);
      if (fatal && Number(row.linked) === 0) {
        detached[side].reports += n;
        if (user !== null) detached[side].users.add(user);
      } else if (user === null || !cohorts[side].entries.has(user)) outside[side] += n;
      else if (fatal) crashed[side].add(user);
      else {
        errored[side].add(user);
        reports[side] += n;
      }
    }
  }
  // An app that never sent an error may not report them at all, so no crashes is not good news.
  const empty: Reason | null =
    reader.all(sql`SELECT 1 FROM errors WHERE app_id = ${appId} AND ts <= ${now} LIMIT 1`).length === 0 ? "no_data" : null;
  const users = both((side) => cohorts[side].entries.size);
  const compare = (counted: Both<Set<string>>) => {
    const { baseline, candidate } = shares(users, counted);
    return { users, count: sizes(counted), ...compareShares(baseline, candidate, { higherIs: "worse", family, empty }) };
  };
  return {
    crashes: {
      ...compare(crashed),
      sessions: both((side) => {
        const { sessions, crashedSessions, mixedSessions } = cohorts[side];
        return { total: sessions, crashed: crashedSessions, mixed: mixedSessions, rate: ratio(crashedSessions, sessions) };
      }),
      /** Fatal reports without a session, such as native crashes sent on the next launch. Not in any rate. */
      detached: both((side) => ({ reports: detached[side].reports, users: detached[side].users.size })),
      /** Fatal reports that do not say enough to belong to a side. */
      unplaced: unplacedFatal,
    },
    errors: { ...compare(errored), reports },
    /** Reports of people who were not seen on that side, such as those without analytics consent. */
    outside,
  };
};

// ───────── What people did ─────────

/** The users whose follow-up has ended, from the moment each one started counting. */
const followed = (starts: Both<Map<string, number>>, length: number, now: number) =>
  both((side) => new Map([...starts[side]].filter(([, at]) => at + length <= now)));
/** Says that people are missing only because it is too soon, when that is why. */
const shortage = (starts: Both<{ size: number }>, complete: Both<{ size: number }>): Reason =>
  SIDES.some((side) => complete[side].size < MIN_USERS && starts[side].size >= MIN_USERS) ? "follow_up" : "few_users";

/** Users who did an event on the same side within the follow-up. One done on another release counts for neither. */
const reached = (context: Context, step: EventStep, starts: Both<Map<string, number>>) => {
  const { appId, input, reader, passes, now, family } = context;
  const length = input.followUpHours * HOUR;
  const complete = followed(starts, length, now);
  const done = both(() => new Set<string>());
  for (const pass of passes) {
    const rows = reader.each(
      sql`SELECT * FROM (
            SELECT user_key, name, ts, ${raw(whereOf(step).length > 0 ? "props" : "NULL props")}, ${placeOf(input, pass.sides)} place
            FROM events WHERE app_id = ${appId} AND kind IN ('track', 'screen') AND name = ${nameOf(step)}
              AND ts BETWEEN ${pass.from} AND ${Math.min(pass.to + length, now)} AND user_key IS NOT NULL AND ${reader.platform}
          ) WHERE place < 2`,
    );
    for (const row of rows) {
      const side = sideOf(row.place)!;
      const user = String(row.user_key);
      const start = complete[side].get(user);
      if (
        start === undefined ||
        row.ts < start ||
        row.ts > start + length ||
        !matches(step, row as { name: unknown; props: unknown })
      )
        continue;
      done[side].add(user);
    }
  }
  const { baseline, candidate } = shares(sizes(complete), done);
  const short = shortage(starts, complete);
  return {
    event: nameOf(step),
    filtered: whereOf(step).length > 0,
    users: sizes(complete),
    count: sizes(done),
    /** Users without the whole follow-up yet. They are not in the share. */
    waiting: both((side) => starts[side].size - complete[side].size),
    ...compareShares(baseline, candidate, {
      higherIs: "better",
      family,
      // Too soon to tell comes first: the event may still arrive.
      empty: done.baseline.size + done.candidate.size === 0 && short !== "follow_up" ? "no_data" : null,
      short,
    }),
  };
};

export const conversion = (context: Context, step: EventStep) =>
  reached(
    context,
    step,
    both((side) => context.cohorts[side].entries),
  );
export const activation = (context: Context, step: EventStep) =>
  reached(
    context,
    step,
    both((side) => context.cohorts[side].started),
  );

/**
 * First payments within the follow-up. The store does not say which build sold them, so a purchase counts for a side only
 * when that is the last thing its user was seen running, on any platform.
 */
export const purchases = (context: Context) => {
  const { appId, input, reader, passes, cohorts, now, family } = context;
  const length = input.followUpHours * HOUR;
  const starts = both((side) => cohorts[side].entries);
  const complete = followed(starts, length, now);
  const bought = both(() => new Set<string>());
  let unattributed = 0;
  let withoutUser = 0;
  const lastPlace = (pass: Pass, user: string, at: number) => {
    const place = placeOf(input, pass.sides);
    const latest = (table: string, ts: string) =>
      reader.all(
        sql`SELECT ${raw(ts)} ts, ${place} place FROM ${raw(table)} WHERE app_id = ${appId} AND user_key = ${user}
              AND ${raw(ts)} <= ${at} ORDER BY ${raw(ts)} DESC LIMIT 1`,
      );
    const [last] = [...latest("events", "ts"), ...latest("perf", "ts"), ...latest("sessions", "started_at")].sort(
      (a, b) => Number(b.ts) - Number(a.ts),
    );
    return last ? sideOf(last.place) : null;
  };
  for (const pass of passes) {
    const rows = reader.all(
      sql`SELECT user_key, ts, store FROM revenue_events WHERE app_id = ${appId} AND price_usd > 0
            AND type IN (${join(
              PURCHASES.map((type) => sql`${type}`),
              ", ",
            )})
            AND COALESCE(environment, 'PRODUCTION') = 'PRODUCTION' AND ts BETWEEN ${pass.from} AND ${Math.min(pass.to + length, now)}`,
    );
    for (const row of rows) {
      if (row.user_key === null) {
        withoutUser++;
        continue;
      }
      const user = String(row.user_key);
      const at = Number(row.ts);
      const within = (side: SideName) => {
        const start = complete[side].get(user);
        return start !== undefined && at >= start && at <= start + length;
      };
      if (!pass.sides.some(within)) continue;
      const store = STORES[String(row.store)];
      const side = store && !store.includes(input.platform.toLowerCase()) ? null : lastPlace(pass, user, at);
      if (side && within(side)) bought[side].add(user);
      else unattributed++;
    }
  }
  const none = reader.all(
    sql`SELECT 1 FROM revenue_events WHERE app_id = ${appId} AND COALESCE(environment, 'PRODUCTION') = 'PRODUCTION' LIMIT 1`,
  );
  const { baseline, candidate } = shares(sizes(complete), bought);
  return {
    users: sizes(complete),
    count: sizes(bought),
    waiting: both((side) => starts[side].size - complete[side].size),
    /** Purchases of these users that cannot be placed: they were last seen running something else, or another store sold them. */
    unattributed,
    /** Purchases of the app in the period that belong to no known user. */
    withoutUser,
    ...compareShares(baseline, candidate, {
      higherIs: "better",
      family,
      empty: none.length === 0 ? "no_data" : null,
      short: shortage(starts, complete),
    }),
  };
};

/** A closed funnel where every step happens on the same side. An update in the middle ends the attempt. */
export const funnel = (context: Context, { steps, windowHours }: NonNullable<ComparisonInput["funnel"]>) => {
  const { appId, input, reader, passes, cohorts, windows, now, family } = context;
  const length = windowHours * HOUR;
  const names = [...new Set(steps.map(nameOf))];
  const withProps = steps.some((step) => whereOf(step).length > 0);
  const counts = both(() => steps.map(() => 0));
  type Ev = { name: string; ts: number; props: unknown };
  type Attempt = { user: string; side: SideName; events: Ev[] };
  for (const pass of passes) {
    const rows = reader.each(
      sql`SELECT * FROM (
            SELECT user_key, name, ts, received_at, rowid row, ${raw(withProps ? "props" : "NULL props")}, ${placeOf(input, pass.sides)} place
            FROM events WHERE app_id = ${appId} AND kind IN ('track', 'screen') AND name IN (${join(
              names.map((name) => sql`${name}`),
              ", ",
            )})
              AND ts BETWEEN ${pass.from} AND ${Math.min(pass.to + length, now)} AND user_key IS NOT NULL AND ${reader.platform}
          ) WHERE place < 2 ORDER BY user_key, place, ts, received_at, row`,
    ) as Iterable<Row & Ev>;
    const close = ({ side, events }: Attempt) => {
      // Someone who has just started has not had time to finish.
      const lastStart = Math.min(windows[side].to, now - length);
      const reach = furthestAttempt(
        events,
        steps.map((step, i) => (e: Ev) => (i > 0 || e.ts <= lastStart) && matches(step, e)),
        length,
      ).times.length;
      for (let i = 0; i < reach; i++) counts[side][i]!++;
    };
    let current = null as Attempt | null;
    for (const row of rows) {
      const side = sideOf(row.place)!;
      const user = String(row.user_key);
      if (!cohorts[side].entries.has(user)) continue;
      if (current?.user !== user || current.side !== side) {
        if (current) close(current);
        current = { user, side, events: [] };
      }
      current.events.push({ name: row.name, ts: Number(row.ts), props: row.props });
    }
    if (current) close(current);
  }
  const users = both((side) => counts[side][0]!);
  return {
    windowHours,
    users,
    /** Each step against the users who took the first one. */
    steps: steps.map((step, i) => ({
      event: nameOf(step),
      filtered: whereOf(step).length > 0,
      count: both((side) => counts[side][i]!),
      comparison:
        i === 0
          ? null
          : compareShares(
              { users: users.baseline, count: counts.baseline[i]! },
              { users: users.candidate, count: counts.candidate[i]! },
              {
                higherIs: "better",
                family: family * (steps.length - 1),
                empty: users.baseline + users.candidate === 0 ? "no_data" : null,
              },
            ),
    })),
  };
};
