// What people did during an outage and in the same hours of the days before: sessions, errors, requests, flows and
// purchases. Each reader walks one day at a time over an index and keeps only counts by person.
import type { DB } from "./db.ts";
import type { ByPhase } from "./incident-impact-evidence.ts";
import { IMPACT_LIMITS as LIMITS } from "./incident-impact-schemas.ts";
import { createPeople, createUnits, splitUnit, unitOf } from "./incident-impact-stats.ts";
import { extentOf, type Phase, phasesOf, shift, type Span, type Windows } from "./incident-impact-windows.ts";
import type { ServiceFlow } from "./service-telemetry-schemas.ts";
import { type Sql, sql } from "./sql.ts";
import { plainHost } from "./service-telemetry.ts";
import { percentile } from "./util.ts";

const MINUTE = 60_000;
/** A session that began this long before may still go on. */
const SESSION_MS = 120 * MINUTE;
const UNKNOWN = "unknown";

export const createEach =
  (db: DB) =>
  <T>(query: Sql) =>
    db.prepare(query.text).iterate(...query.params) as Iterable<T>;
export type Each = ReturnType<typeof createEach>;

export interface Segment {
  platform: string;
  version: string | null;
}
const segmentOf = (platform: string | null, version: string | null): Segment => ({
  platform: platform ?? UNKNOWN,
  version: version ?? UNKNOWN,
});
export const segmentKey = (x: Segment) => JSON.stringify([x.platform, x.version]);

export interface Scope {
  each: Each;
  appId: string;
  /** Which rows are of the environment of the service. */
  environment: Sql;
  personOf: ReturnType<typeof createPeople>;
}
export const byPhase = (): ByPhase => ({ outage: createUnits(), before: createUnits(), after: createUnits() });
/** Whose unit belongs to which platform and version. */
export type Segments = Map<number, Segment>;

export interface Session {
  person: number;
  from: number;
  to: number;
  segment: Segment;
}
/** The sessions that touch some time. Every other figure is about their people. */
export const readSessions = ({ each, appId, environment, personOf }: Scope, { from, to }: Span, lookback = SESSION_MS) => {
  const sessions: Session[] = [];
  for (const x of each<{ user: string; a: number; b: number; platform: string | null; version: string | null }>(
    sql`SELECT user_key user, started_at a, last_seen b, platform, app_version version FROM sessions
        WHERE app_id = ${appId} AND started_at >= ${from - lookback} AND started_at < ${to} AND last_seen >= ${from}
          AND user_key IS NOT NULL AND ${environment} ORDER BY started_at`,
  ))
    sessions.push({ person: personOf(x.user), from: x.a, to: x.b, segment: segmentOf(x.platform, x.version) });
  return sessions;
};
/** People by version, each one with every version that they ran. */
export const versionsOf = (sessions: readonly Session[]) => {
  const versions = new Map<string, Set<number>>();
  for (const x of sessions) {
    const key = segmentKey(x.segment);
    const own = versions.get(key);
    if (own) own.add(x.person);
    else versions.set(key, new Set([x.person]));
  }
  return versions;
};

/** How much of an outage can be read, when there are too many rows: the part that fits on every day. */
export const fitting = (
  { each, appId }: Scope,
  spans: readonly Span[],
  days: readonly number[],
  flows: readonly ServiceFlow[],
) => {
  const whole = { from: spans[0]!.from, to: spans.at(-1)!.to };
  const lists = [
    (x: Span) => sql`FROM perf WHERE app_id = ${appId} AND name = 'http.request' AND ts >= ${x.from} AND ts < ${x.to}`,
    (x: Span) => sql`FROM errors WHERE app_id = ${appId} AND ts >= ${x.from} AND ts < ${x.to}`,
    ...flows.map(
      ({ from }) =>
        (x: Span) =>
          sql`FROM events WHERE app_id = ${appId} AND kind = ${from.kind} AND name = ${from.name} AND ts >= ${x.from} AND ts < ${x.to}`,
    ),
  ];
  let [fits, isBusy] = [whole.to - whole.from, false];
  for (const day of days)
    for (const list of lists) {
      const span = shift(whole, day);
      const nth = (n: number) => {
        for (const x of each<{ ts: number }>(sql`SELECT ts ${list(span)} ORDER BY ts LIMIT 1 OFFSET ${n}`)) return x.ts;
        return null;
      };
      if (nth(Math.floor(LIMITS.rows / 4)) === null) continue;
      isBusy = true;
      const last = nth(LIMITS.rows);
      if (last !== null) fits = Math.min(fits, last - span.from);
    }
  const isCut = fits < whole.to - whole.from;
  return { cutMs: Math.max(fits, MINUTE), isCut, isBusy };
};

type Read = { scope: Scope; windows: Windows; days: readonly number[] };

/** Who had an error or a crash, of the people with a session, and who had each issue. */
export const readErrors = ({ scope, windows, days }: Read, sessions: ReadonlyMap<number, readonly Session[]>) => {
  const { each, appId, environment, personOf } = scope;
  const [errors, crashes] = [byPhase(), byPhase()];
  const segments: Segments = new Map();
  const issues = new Map<string, Set<number>>();
  const phases = phasesOf(windows);
  for (const [i, day] of days.entries()) {
    for (const x of sessions.get(day) ?? [])
      for (const phase of phases(day, x.from, x.to)) {
        errors[phase].add(x.person, i, false);
        crashes[phase].add(x.person, i, false);
        if (phase === "outage") segments.set(unitOf(x.person, i), x.segment);
      }
    const { from, to } = shift(extentOf(windows), day);
    for (const x of each<{ ts: number; user: string; fatal: number; issue: string }>(
      sql`SELECT ts, user_key user, fatal, issue_id issue FROM errors
          WHERE app_id = ${appId} AND ts >= ${from} AND ts < ${to} AND user_key IS NOT NULL AND ${environment}`,
    )) {
      const person = personOf(x.user);
      for (const phase of phases(day, x.ts)) {
        // Someone without a session is in no share, or the share would have more people affected than people.
        if (!errors[phase].mark(person, i)) continue;
        if (x.fatal === 1) crashes[phase].mark(person, i);
        if (phase !== "outage") continue;
        const own = issues.get(x.issue);
        // Only what happens in the outage can have risen, and it is read first.
        if (own) own.add(unitOf(person, i));
        else if (i === 0) issues.set(x.issue, new Set([unitOf(person, i)]));
      }
    }
  }
  return { errors, crashes, segments, issues };
};

type Speed = Map<number, { n: number; sum: number }>;
/** People whose requests took longer than those of 95 % of the usual ones, on average. */
const slowOf = (speeds: Record<Phase, Speed>) => {
  const units = byPhase();
  for (const phase of ["outage", "before", "after"] as const) {
    const means = [...speeds[phase]].map(([unit, { n, sum }]) => ({ ...splitUnit(unit), mean: sum / n }));
    const usual = means.filter((x) => x.day > 0).map((x) => x.mean);
    const limit = percentile(
      usual.sort((a, b) => a - b),
      0.95,
    );
    for (const x of means) units[phase].add(x.person, x.day, limit !== null && x.mean > limit);
  }
  return units;
};

/** The failed ones to the service in the outage. The first `refs` are looked for in the spans of the backends. */
export interface FailedRequests {
  count: number;
  noContext: number;
  refs: { traceId: string; spanId: string; propagated: boolean }[];
}

/** The requests to the service, and the ones to other places to compare with. */
export const readRequests = ({ scope, windows, days }: Read, isService: (host: string, path: string) => boolean) => {
  const { each, appId, environment, personOf } = scope;
  const group = () => ({
    failures: byPhase(),
    speeds: { outage: new Map(), before: new Map(), after: new Map() } as Record<Phase, Speed>,
  });
  const [service, other] = [group(), group()];
  const segments: Segments = new Map();
  const latency = { outage: [] as number[], usual: [] as number[] };
  const traces: { traceId: string; at: number; nested: boolean }[] = [];
  const failed: FailedRequests = { count: 0, noContext: 0, refs: [] };
  const phases = phasesOf(windows);
  for (const [i, day] of days.entries()) {
    const { from, to } = shift(extentOf(windows), day);
    for (const x of each<{
      ts: number;
      user: string;
      value: number;
      platform: string | null;
      version: string | null;
      host: unknown;
      path: unknown;
      code: number | null;
      status: string | null;
      trace: string | null;
      parent: string | null;
      span: string | null;
      propagated: number | null;
    }>(
      sql`SELECT ts, user_key user, value, platform, app_version version, json_extract(attrs, '$.host') host,
            json_extract(attrs, '$.path') path, json_extract(attrs, '$.status') code, status, trace_id trace, parent_span_id parent,
            span_id span, propagated
          FROM perf WHERE app_id = ${appId} AND name = 'http.request' AND ts >= ${from} AND ts < ${to}
            AND user_key IS NOT NULL AND ${environment}`,
    )) {
      const found = phases(day, x.ts);
      if (found.length === 0) continue;
      const host = typeof x.host === "string" ? plainHost(x.host) : "";
      const mine = isService(host, typeof x.path === "string" ? x.path : "");
      // Nobody knows where a request without a host went, unless its path is one that people chose.
      if (!mine && host === "") continue;
      const { failures, speeds } = mine ? service : other;
      const hasFailed = x.code === null ? x.status === "error" : x.code === 0 || x.code >= 500;
      const person = personOf(x.user);
      for (const phase of found) {
        failures[phase].add(person, i, hasFailed);
        if (!hasFailed) {
          const speed = speeds[phase].get(unitOf(person, i));
          if (speed) {
            speed.n++;
            speed.sum += x.value;
          } else speeds[phase].set(unitOf(person, i), { n: 1, sum: x.value });
        }
        if (phase !== "outage" || !mine) continue;
        segments.set(unitOf(person, i), segmentOf(x.platform, x.version));
        if (!hasFailed) {
          latency[i === 0 ? "outage" : "usual"].push(x.value);
          continue;
        }
        if (i !== 0) continue;
        failed.count++;
        if (x.propagated === 0) failed.noContext++;
        else if (failed.refs.length < LIMITS.reach)
          failed.refs.push({ traceId: x.trace ?? "", spanId: x.span ?? "", propagated: x.propagated === 1 });
        if (x.trace !== null && traces.length < 200) traces.push({ traceId: x.trace, at: x.ts, nested: x.parent !== null });
      }
    }
  }
  const summary = (values: number[]) => {
    values.sort((a, b) => a - b);
    return { requests: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95) };
  };
  // The ones that were part of something larger say more.
  const shown = new Map(traces.sort((a, b) => Number(b.nested) - Number(a.nested) || b.at - a.at).map((x) => [x.traceId, x.at]));
  return {
    service: { failures: service.failures, slow: slowOf(service.speeds) },
    other: { failures: other.failures, slow: slowOf(other.speeds) },
    segments,
    latency: { outage: summary(latency.outage), usual: summary(latency.usual) },
    failed,
    traces: [...shown].slice(0, LIMITS.related).map(([traceId, at]) => ({ traceId, at })),
  };
};

/** Of the people who began a flow, who completed it in time. Whoever still has time to do it is left out. */
export const readFlow = ({ scope, windows, days }: Read, flow: ServiceFlow, now: number) => {
  const { each, appId, environment, personOf } = scope;
  const units = byPhase();
  const phases = phasesOf(windows);
  const within = flow.withinMinutes * MINUTE;
  const rows = ({ kind, name }: ServiceFlow["from"], from: number, to: number) =>
    each<{ ts: number; user: string }>(
      sql`SELECT ts, user_key user FROM events WHERE app_id = ${appId} AND kind = ${kind} AND name = ${name}
          AND ts >= ${from} AND ts < ${to} AND user_key IS NOT NULL AND ${environment} ORDER BY ts`,
    );
  for (const [i, day] of days.entries()) {
    const { from, to } = shift(extentOf(windows), day);
    const began = new Map<number, Partial<Record<Phase, number>>>();
    for (const x of rows(flow.from, from, to)) {
      if (x.ts + within > now) break;
      const person = personOf(x.user);
      for (const phase of phases(day, x.ts)) {
        const own = began.get(person) ?? {};
        own[phase] ??= x.ts;
        began.set(person, own);
        units[phase].add(person, i, false);
      }
    }
    for (const x of rows(flow.to, from, to + within)) {
      const person = personOf(x.user);
      for (const [phase, at] of Object.entries(began.get(person) ?? {}) as [Phase, number][])
        if (x.ts > at && x.ts - at <= within) units[phase].mark(person, i);
    }
  }
  return units;
};

/** How many people paid in the same time of each day. Never the sandbox of the store. */
export const countBuyers = ({ each, appId }: Scope, { outage }: Windows, day: number) => {
  const buyers = new Set<string>();
  for (const span of outage) {
    const { from, to } = shift(span, day);
    for (const x of each<{ buyer: string }>(
      sql`SELECT COALESCE(user_key, app_user_id, id) buyer FROM revenue_events WHERE app_id = ${appId}
          AND ts >= ${from} AND ts < ${to} AND price_usd > 0 AND COALESCE(environment, 'PRODUCTION') = 'PRODUCTION'`,
    ))
      buyers.add(x.buyer);
  }
  return buyers.size;
};
