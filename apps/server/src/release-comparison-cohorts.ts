// Who was seen running each side of a release comparison.
//
// A record belongs to a side when its own `ctx` names it. A session keeps the context of its first event, but an update
// can restart the app inside the same session, so events and measurements are read too, and a session that also ran
// something else does not count as one of either side.
//
// Someone who ran both belongs to both, each time from their first record there. Leaving them out would keep only those
// who never update on one side, and new installations on the other.
import type { DB } from "./db.ts";
import type { Row } from "./metrics-base.ts";
import {
  type ComparisonInput,
  RELEASE_FIELDS,
  type ReleaseField,
  SEGMENT_FIELDS,
  type SegmentField,
} from "./release-comparison-schemas.ts";
import { MAX_PLATFORMS } from "./release-health.ts";
import { join, raw, Sql, sql } from "./sql.ts";
import { DAY } from "./util.ts";

export const SIDES = ["baseline", "candidate"] as const;
export type SideName = (typeof SIDES)[number];
export type Both<T> = Record<SideName, T>;
export const both = <T>(make: (side: SideName) => T): Both<T> => ({ baseline: make("baseline"), candidate: make("candidate") });

/** Where a record falls. `unknown` could be one of the sides, but does not say it. `outside` is out of the segment. */
const PLACE = { baseline: 0, candidate: 1, other: 2, unknown: 3, outside: 4 } as const;
export const sideOf = (place: unknown): SideName | null => (Number(place) < 2 ? SIDES[Number(place)]! : null);
export const isUnknown = (place: unknown) => Number(place) === PLACE.unknown;

export type Span = { from: number; to: number };
/** Records to read at once, and the sides to look for in them. */
export type Pass = Span & { sides: readonly SideName[] };

const eq = (column: string, value: string) =>
  column === "update_id" ? sql`LOWER(update_id) = ${value.toLowerCase()}` : sql`${raw(column)} = ${value}`;
/** The conditions on the fields of `ctx` that were given. */
const conditions = <K extends string>(columns: Record<K, string>, values: Partial<Record<K, string | undefined>>) =>
  (Object.entries(columns) as [K, string][]).flatMap(([field, column]) => {
    const value = values[field];
    return value === undefined ? [] : [{ column, is: eq(column, value) }];
  });
type Condition = ReturnType<typeof conditions>[number];
const holds = (list: Condition[]) =>
  join(
    list.map((x) => x.is),
    " AND ",
  );
const mayHold = (list: Condition[]) =>
  join(
    list.map((x) => sql`(${raw(x.column)} IS NULL OR ${x.is})`),
    " AND ",
  );

/** The place of a row of events, sessions, errors or perf, as SQL. */
export const placeOf = (input: ComparisonInput, sides: readonly SideName[]): Sql => {
  const segment = [
    ...conditions({ platform: "platform" }, { platform: input.platform }),
    ...conditions<SegmentField>(SEGMENT_FIELDS, input.segment),
  ];
  const selected = sides.map((side) => ({ side, list: conditions<ReleaseField>(RELEASE_FIELDS, input[side]) }));
  return sql`CASE ${join(
    selected.map(({ side, list }) => sql`WHEN ${holds([...segment, ...list])} THEN ${raw(String(PLACE[side]))}`),
    " ",
  )} WHEN NOT (${mayHold(segment)}) THEN 4 WHEN ${join(
    selected.map(({ list }) => sql`(${mayHold(list)})`),
    " OR ",
  )} THEN 3 ELSE 2 END`;
};

const wholeDays = ({ from, to }: { from: string; to: string }, now: number): Span => ({
  from: Date.parse(`${from}T00:00:00Z`),
  to: Math.min(Date.parse(`${to}T00:00:00Z`) + DAY - 1, now),
});
/** The period that was asked for on each side. */
export const requested = ({ window: w }: ComparisonInput, now: number): Both<Span> => {
  if (w.mode === "historical") return both((side) => wholeDays(w[side], now));
  const today = Math.floor(now / DAY) * DAY;
  const span = w.range ? wholeDays(w.range, now) : { from: today - (w.days - 1) * DAY, to: now };
  return { baseline: span, candidate: span };
};

export interface Cohort {
  /** First record of each user in the window. */
  entries: Map<string, number>;
  /** When each new user was first seen in the app, if that was already on this side. */
  started: Map<string, number>;
  newUsers: number;
  /** Sessions that only ran this side, and the ones among them with a crash. */
  sessions: number;
  crashedSessions: number;
  mixedSessions: number;
  updates: number;
}
const emptyCohort = (): Cohort => ({
  entries: new Map(),
  started: new Map(),
  newUsers: 0,
  sessions: 0,
  crashedSessions: 0,
  mixedSessions: 0,
  updates: 0,
});
export interface Records {
  total: number;
  compared: number;
  unknown: number;
  withoutUser: number;
}

export const createCohortReader = (db: DB, appId: string, input: ComparisonInput) => {
  const all = (query: Sql) => db.prepare(query.text).all(...query.params) as Row[];
  const each = (query: Sql) => db.prepare(query.text).iterate(...query.params) as Iterable<Row>;
  const platform = sql`(platform = ${input.platform} OR platform IS NULL)`;
  const during = (span: Span, column = "ts") => sql`app_id = ${appId} AND ${raw(column)} BETWEEN ${span.from} AND ${span.to}`;

  /** When a side was first and last seen in a period, or null. */
  const seen = (side: SideName, span: Span): Span | null => {
    const place = placeOf(input, [side]);
    const end = (order: "ASC" | "DESC") =>
      [
        ["events", "ts"],
        ["perf", "ts"],
        ["sessions", "started_at"],
      ].flatMap(([table, ts]) =>
        all(
          sql`SELECT ${raw(ts!)} ts FROM ${raw(table!)} WHERE ${during(span, ts)} AND user_key IS NOT NULL AND ${place} = ${PLACE[side]}
              ORDER BY ${raw(ts!)} ${raw(order)} LIMIT 1`,
        ).map((x) => Number(x.ts)),
      );
    const first = end("ASC");
    return first.length > 0 ? { from: Math.min(...first), to: Math.max(...end("DESC")) } : null;
  };

  /** First session ever of the users with a session in the period, and what it ran. */
  const firstSessions = (pass: Pass) => {
    const rows = each(
      sql`SELECT user_key, MIN(ts) first, place FROM (
            SELECT user_key, started_at ts, ${placeOf(input, pass.sides)} place FROM sessions
            WHERE app_id = ${appId} AND user_key IN
              (SELECT user_key FROM sessions WHERE ${during(pass, "started_at")} AND user_key IS NOT NULL)
          ) GROUP BY user_key`,
    );
    const firsts = new Map<string, { at: number; side: SideName | null }>();
    for (const row of rows) firsts.set(String(row.user_key), { at: Number(row.first), side: sideOf(row.place) });
    return firsts;
  };

  /**
   * Reads the users and sessions of a pass into `cohorts`, and adds everyone seen on the platform to `observed`.
   *
   * Errors only tell what a session ran (`seen` is 0). They never make anyone part of a side: they can arrive without
   * analytics consent, and then only from the people who had one.
   */
  const read = (pass: Pass, cohorts: Both<Cohort>, observed: Set<string>, records: Records) => {
    const firsts = firstSessions(pass);
    const wanted = (user: string) => {
      if (input.segment.users === "all") return true;
      const first = firsts.get(user);
      return first !== undefined && (input.segment.users === "new" ? first.at >= pass.from : first.at < pass.from);
    };
    const place = placeOf(input, pass.sides);
    const rows = each(
      sql`SELECT session_id, user_key, place, MIN(CASE WHEN seen = 1 THEN ts END) first, SUM(seen) n, MAX(crashed) crashed,
                 MAX(own) own
          FROM (
            SELECT id session_id, user_key, started_at ts, 1 seen, crashed, 1 own, ${place} place FROM sessions
              WHERE ${during(pass, "started_at")} AND ${platform}
            UNION ALL SELECT session_id, user_key, ts, 1, 0, 0, ${place} FROM events WHERE ${during(pass)} AND ${platform}
            UNION ALL SELECT session_id, user_key, ts, 1, 0, 0, ${place} FROM perf WHERE ${during(pass)} AND ${platform}
            UNION ALL SELECT session_id, user_key, ts, 0, 0, 0, ${place} FROM errors
              WHERE ${during(pass)} AND ${platform} AND session_id IS NOT NULL
          ) GROUP BY session_id, user_key, place ORDER BY session_id`,
    );
    let session: { id: unknown; side: SideName | null; crashed: boolean; places: Set<number> } | null = null;
    const closeSession = () => {
      if (!session?.side) return;
      const cohort = cohorts[session.side];
      if ([...session.places].some((x) => x !== PLACE.unknown && x !== PLACE[session!.side!])) cohort.mixedSessions++;
      else {
        cohort.sessions++;
        if (session.crashed) cohort.crashedSessions++;
      }
    };
    for (const row of rows) {
      const side = sideOf(row.place);
      const user = row.user_key === null ? null : String(row.user_key);
      const seenRecords = Number(row.n);
      if (Number(row.place) !== PLACE.outside) {
        records.total += seenRecords;
        if (side) records.compared += seenRecords;
        if (isUnknown(row.place)) records.unknown += seenRecords;
        if (user === null) records.withoutUser += seenRecords;
      }
      const included = user !== null && wanted(user);
      if (included && row.first !== null && Number(row.place) !== PLACE.outside) {
        observed.add(user);
        if (side) {
          const { entries } = cohorts[side];
          entries.set(user, Math.min(entries.get(user) ?? Infinity, Number(row.first)));
        }
      }
      if (session?.id !== row.session_id) {
        closeSession();
        session = row.session_id === null ? null : { id: row.session_id, side: null, crashed: false, places: new Set() };
      }
      if (!session) continue;
      session.places.add(Number(row.place));
      if (Number(row.own) === 1 && included && side) {
        session.side = side;
        session.crashed = Number(row.crashed) === 1;
      }
    }
    closeSession();
    for (const side of pass.sides) {
      const cohort = cohorts[side];
      for (const user of cohort.entries.keys()) {
        const first = firsts.get(user);
        if (!first || first.at < pass.from) continue;
        cohort.newUsers++;
        if (first.side === side) cohort.started.set(user, first.at);
      }
    }
    for (const row of all(
      sql`SELECT place, COUNT(DISTINCT LOWER(update_id)) updates FROM (
            SELECT update_id, ${place} place FROM sessions WHERE ${during(pass, "started_at")} AND ${platform} AND update_id IS NOT NULL
          ) WHERE place < 2 GROUP BY place`,
    ))
      cohorts[sideOf(row.place)!].updates = Number(row.updates);
  };

  return { all, each, during, platform, seen, read };
};
export type CohortReader = ReturnType<typeof createCohortReader>;

/** The passes that read both windows: one when they are the same. */
export const passesOf = (windows: Both<Span>): Pass[] =>
  windows.baseline.from === windows.candidate.from && windows.baseline.to === windows.candidate.to
    ? [{ ...windows.baseline, sides: SIDES }]
    : SIDES.map((side) => ({ ...windows[side], sides: [side] }));

export const newCohorts = () => both(emptyCohort);

/** What each user could choose to compare in a period: the releases and segments that were seen, by platform. */
export const comparisonOptions = (db: DB, appId: string, { from, to }: Span) => {
  const fields = { ...RELEASE_FIELDS, ...SEGMENT_FIELDS };
  const columns = Object.values(fields).join(", ");
  const source = (table: string, ts: string) =>
    `SELECT platform, ${columns}, user_key, ${ts} ts FROM ${table} WHERE app_id = ? AND ${ts} BETWEEN ? AND ? AND platform IS NOT NULL`;
  const rows = db
    .prepare(
      `WITH seen AS MATERIALIZED (
         SELECT platform, ${columns}, user_key, MIN(ts) first, MAX(ts) last
         FROM (${source("events", "ts")} UNION ALL ${source("perf", "ts")} UNION ALL ${source("sessions", "started_at")})
         GROUP BY platform, ${columns}, user_key
       )
       ${Object.entries(fields)
         .map(
           ([field, column]) =>
             `SELECT '${field}' field, platform, ${field === "updateId" ? `LOWER(${column})` : column} value,
                COUNT(DISTINCT user_key) users, MIN(first) first, MAX(last) last
              FROM seen WHERE ${column} IS NOT NULL GROUP BY 2, 3`,
         )
         .join(" UNION ALL ")}
       ORDER BY platform, field, last DESC, value`,
    )
    .all(...Array.from({ length: 3 }, () => [appId, from, to]).flat()) as Row[];
  type Option = { value: string; users: number; firstSeen: number; lastSeen: number };
  const platforms = new Map<string, Record<ReleaseField | SegmentField, Option[]>>();
  for (const row of rows) {
    const platform = String(row.platform);
    let options = platforms.get(platform);
    if (!options)
      platforms.set(
        platform,
        (options = Object.fromEntries(Object.keys(fields).map((field) => [field, []])) as unknown as Record<
          ReleaseField | SegmentField,
          Option[]
        >),
      );
    const list = options[row.field as ReleaseField | SegmentField];
    if (list.length < MAX_OPTIONS)
      list.push({
        value: String(row.value),
        users: Number(row.users),
        firstSeen: Number(row.first),
        lastSeen: Number(row.last),
      });
  }
  const all = [...platforms].map(([platform, options]) => ({ platform, ...options }));
  if (all.length <= MAX_PLATFORMS) return { platforms: all };
  // Anybody can invent a platform, so with too many the ones with the most users stay, in the same order.
  const usersOf = ({ platform: _, ...options }: (typeof all)[number]) =>
    Math.max(0, ...Object.values(options).flatMap((list) => list.map((o) => o.users)));
  const kept = new Set(all.toSorted((a, b) => usersOf(b) - usersOf(a)).slice(0, MAX_PLATFORMS));
  return { platforms: all.filter((p) => kept.has(p)), omittedPlatforms: all.length - MAX_PLATFORMS };
};
/** The latest values of each field that are offered. */
const MAX_OPTIONS = 50;
