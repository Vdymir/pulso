// How long the app took on each side of a release comparison: startup, screens and requests.
import { ratio } from "./metrics-base.ts";
import { type Both, both, placeOf, sideOf, SIDES } from "./release-comparison-cohorts.ts";
import type { Context } from "./release-comparison-metrics.ts";
import {
  compareQuantiles,
  criticalValue,
  type Measured,
  measurements,
  quantiles,
  type Reason,
} from "./release-comparison-stats.ts";
import { join, raw, type Sql, sql } from "./sql.ts";

/** The newest measurements of each kind that are read, so a busy app does not fill the memory. */
const MAX_ROWS = 200_000;
/** Screens and requests compared, by number of measurements and never by their difference. */
export const MAX_GROUPS = 10;

const sizes = (sides: Both<Measured>) => both((side) => sides[side].size);

type Group = { sides: Both<Measured>; failures: Both<number>; samples: number };

const readMeasurements = (
  { appId, input, reader, passes, cohorts }: Context,
  name: string,
  attrs: readonly string[],
  extra: Sql = sql`1`,
) => {
  const groups = new Map<string, Group>();
  let sampled = false;
  for (const pass of passes) {
    let read = 0;
    const rows = reader.each(
      sql`SELECT user_key, value, place${join(
        attrs.map((x) => sql`, json_extract(attrs, ${`$.${x}`}) ${raw(x)}`),
        "",
      )} FROM (
            SELECT ts, user_key, value, attrs, ${placeOf(input, pass.sides)} place FROM perf
            WHERE app_id = ${appId} AND name = ${name} AND unit = 'ms' AND ts BETWEEN ${pass.from} AND ${pass.to}
              AND user_key IS NOT NULL AND ${reader.platform} AND ${extra}
          ) WHERE place < 2 ORDER BY ts DESC LIMIT ${MAX_ROWS}`,
    );
    for (const row of rows) {
      read++;
      const side = sideOf(row.place)!;
      const user = String(row.user_key);
      if (!cohorts[side].entries.has(user)) continue;
      const key = JSON.stringify(attrs.filter((x) => x !== "status").map((x) => row[x] ?? null));
      let group = groups.get(key);
      if (!group)
        groups.set(key, (group = { sides: both(() => new Map<string, number[]>()), failures: both(() => 0), samples: 0 }));
      const own = group.sides[side].get(user);
      if (own) own.push(Number(row.value));
      else group.sides[side].set(user, [Number(row.value)]);
      group.samples++;
      if (attrs.includes("status") && row.status !== null && (Number(row.status) === 0 || Number(row.status) >= 500))
        group.failures[side]++;
    }
    if (read === MAX_ROWS) sampled = true;
  }
  return { groups, sampled };
};

/** p50 and p95 of one group. `family` is how many percentiles are read together. */
const latency = (sides: Both<Measured>, family: number, empty?: Reason | null) => {
  const z = criticalValue(family);
  const at = both((side) => quantiles(sides[side], z));
  const users = sizes(sides);
  const fewest = Math.min(users.baseline, users.candidate);
  const compare = (p: number) => compareQuantiles(at.baseline(p), at.candidate(p), fewest, empty);
  return { users, samples: both((side) => measurements(sides[side])), p50: compare(0.5), p95: compare(0.95) };
};

export const startup = (context: Context) => {
  const { groups, sampled } = readMeasurements(
    context,
    "app.start",
    ["source"],
    sql`COALESCE(json_extract(attrs, '$.type'), 'cold') <> 'warm'`,
  );
  // SDKs that do not say what they count from count from their own start.
  const sources = new Map<string, Both<Measured>>();
  let total = 0;
  for (const [key, group] of groups) {
    const source = String((JSON.parse(key) as [string | null])[0] ?? "sdk_init");
    const known = sources.get(source);
    total += group.samples;
    if (!known) sources.set(source, group.sides);
    else
      for (const side of SIDES)
        for (const [user, values] of group.sides[side]) known[side].set(user, [...(known[side].get(user) ?? []), ...values]);
  }
  // Values from different moments never mix: the source that both sides have, by its smaller side.
  const shared = (sides: Both<Measured>) => Math.min(sides.baseline.size, sides.candidate.size);
  const [best] = [...sources].sort((a, b) => shared(b[1]) - shared(a[1]) || a[0].localeCompare(b[0]));
  const usable = best && shared(best[1]) > 0 ? best : null;
  const sides = usable?.[1] ?? both((): Measured => new Map());
  const seenOn = both((side) => [...sources.values()].some((x) => x[side].size > 0));
  const empty: Reason | null = usable
    ? null
    : seenOn.baseline && seenOn.candidate
      ? "different_sources"
      : seenOn.baseline || seenOn.candidate
        ? "few_users"
        : "no_data";
  const result = latency(sides, 2 * context.family, empty);
  return {
    source: usable?.[0] ?? null,
    ...result,
    /** Measurements left out because they count from another moment. */
    leftOut: total - result.samples.baseline - result.samples.candidate,
    sampled,
  };
};

const largest = (groups: Map<string, Group>, usable: (key: (string | null)[]) => boolean) => {
  const list = [...groups]
    .map(([key, group]) => ({ key: JSON.parse(key) as (string | null)[], group }))
    .filter((x) => usable(x.key))
    .sort((a, b) => b.group.samples - a.group.samples || a.key.join().localeCompare(b.key.join()));
  return { rows: list.slice(0, MAX_GROUPS), omitted: Math.max(list.length - MAX_GROUPS, 0) };
};

export const screens = (context: Context) => {
  const { groups, sampled } = readMeasurements(context, "screen.load", ["screen"]);
  const { rows, omitted } = largest(groups, ([screen]) => !!screen);
  return {
    rows: rows.map(({ key, group }) => ({ screen: String(key[0]), ...latency(group.sides, rows.length * 2 * context.family) })),
    omitted,
    sampled,
  };
};

export const http = (context: Context) => {
  const { groups, sampled } = readMeasurements(context, "http.request", ["method", "host", "path", "status"]);
  const { rows, omitted } = largest(groups, ([method, , path]) => !!method && !!path);
  return {
    rows: rows.map(({ key: [method, host, path], group }) => {
      const result = latency(group.sides, rows.length * 2 * context.family);
      return {
        method: String(method),
        host: String(host ?? ""),
        path: String(path),
        ...result,
        /** Requests that failed, over all of them. A route that fails fast looks quicker. */
        failureRate: both((side) => ratio(group.failures[side], result.samples[side])),
      };
    }),
    omitted,
    sampled,
  };
};
