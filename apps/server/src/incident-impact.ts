// What happened in the apps while a service was down (protocol/incident-impact.md): the same people, hours and measures
// against the days before, and how strong the evidence is. Everything is worked out when somebody asks, so late telemetry
// and corrections count. Only what joins a service to its requests is kept (service-telemetry.ts).
import type { TelemetryLinks } from "./telemetry-reads.ts";
import { type DB, parse, snapshot } from "./db.ts";
import { createImpactDays } from "./incident-impact-days.ts";
import { type Counted, decide, LOOKS, measure } from "./incident-impact-evidence.ts";
import {
  countBuyers,
  createEach,
  type FailedRequests,
  fitting,
  readErrors,
  readFlow,
  readRequests,
  type Scope,
  type Segment,
  segmentKey,
  type Segments,
} from "./incident-impact-read.ts";
import {
  type IncidentImpact,
  IMPACT_LIMITS as LIMITS,
  type IssueServiceIncidents,
  type Limit,
} from "./incident-impact-schemas.ts";
import { compare, createPeople, createTotals, createUnits, totalsOf, type Units } from "./incident-impact-stats.ts";
import { extentOf, type Outage, outageOf, shift, windowsOf } from "./incident-impact-windows.ts";
import { standsForMs } from "./monitor-history.ts";
import type { MonitorInput } from "./monitor-schemas.ts";
import { criticalValue } from "./release-comparison-stats.ts";
import type { IncidentRow } from "./service-incidents.ts";
import { matcherOf, type ServiceTelemetryStore } from "./service-telemetry.ts";
import { type Sql, sql } from "./sql.ts";
import { DAY } from "./util.ts";

type Row = IncidentRow & { m_seen: number | null; m_settings: string | null; m_created: number | null };
/** Fewest people on a usual day to notice that they are missing. */
const NOTICEABLE = 10;
const TEXT = 200;
/** How far back an issue is looked for in incidents, and how many of them. */
const ISSUE = { days: 30, incidents: 100, shown: 20 };

const rangeOf = (counts: readonly number[]) => {
  const sorted = [...counts].sort((a, b) => a - b);
  return { low: sorted[0] ?? 0, median: sorted[Math.floor((sorted.length - 1) / 2)] ?? 0, high: sorted.at(-1) ?? 0 };
};

export const createIncidentImpact = (
  db: DB,
  {
    telemetry,
    links,
    backendDays,
    now,
  }: { telemetry: ServiceTelemetryStore; links: TelemetryLinks; backendDays: number; now: () => number },
) => {
  const each = createEach(db);
  const days = createImpactDays(db);
  const q = {
    incident: db.prepare(
      `SELECT i.*, m.conclusive_at m_seen, m.settings m_settings, m.created_at m_created FROM service_incidents i
       LEFT JOIN monitors m ON m.id = i.monitor_id WHERE i.app_id = ? AND i.id = ?`,
    ),
    events: db.prepare(
      "SELECT kind, at, details FROM service_incident_events WHERE incident_id = ? AND kind <> 'note' ORDER BY at, id",
    ),
    environments: db.prepare(
      `SELECT environment, COUNT(*) n FROM (SELECT environment FROM sessions WHERE app_id = ? AND started_at < ?
         ORDER BY started_at DESC LIMIT 20000) GROUP BY environment`,
    ),
    issue: db.prepare("SELECT type, message, first_seen FROM issues WHERE id = ?"),
    known: db.prepare("SELECT 1 FROM issues WHERE app_id = ? AND id = ?"),
    recent: db.prepare(
      `SELECT * FROM service_incidents WHERE app_id = ? AND started_at < ? AND (ended_at IS NULL OR ended_at > ?)
       ORDER BY started_at DESC, id LIMIT ${ISSUE.incidents}`,
    ),
    all: db.prepare("SELECT COUNT(*) n FROM errors WHERE issue_id = ? AND ts >= ? AND ts <= ?"),
    during: db.prepare(
      "SELECT COUNT(*) n FROM errors WHERE issue_id = ? AND ts >= ? AND ts <= ? AND (environment = ? OR environment IS NULL)",
    ),
  };

  const outageRow = (row: Row): Outage => {
    const settings = parse<MonitorInput>(row.m_settings);
    const seen = (row.m_seen ?? row.last_failure_at) + (settings ? standsForMs(settings) : 0);
    return {
      startedAt: row.started_at,
      startedExact: row.started_exact === 1,
      lastOkAt: row.last_ok_at,
      seenUntil: Math.max(row.started_at, Math.min(now(), seen)),
      endedAt: row.ended_at,
      recovered: row.end_reason === "recovered",
      upMs: row.up_ms,
      unobservedMs: row.unobserved_ms + row.pending_ms,
      intervalMs: (settings?.intervalSeconds ?? 300) * 1000,
      timeline: (q.events.all(row.id) as { kind: string; at: number; details: string | null }[]).map((e) => ({
        kind: e.kind,
        at: e.at,
        from: parse<{ from?: number }>(e.details)?.from,
      })),
    };
  };

  /** The rows of the environment of the service. Without any that says one, all of them, and the answer tells it. */
  const environmentOf = (appId: string, name: string, until: number): { rows: Sql; limit: Limit | null } => {
    const found = q.environments.all(appId, until) as { environment: string | null; n: number }[];
    if (found.length === 0 || found.some((x) => x.environment === name)) return { rows: sql`environment = ${name}`, limit: null };
    return found.every((x) => x.environment === null)
      ? { rows: sql`environment IS NULL`, limit: "environment_unknown" }
      : { rows: sql`environment = ${name}`, limit: "environment_missing" };
  };

  /** The largest platforms and versions. Their size chooses them, never what happened to them. */
  const segmentsOf = (units: Units, segments: Segments) => {
    const groups = new Map<string, { segment: Segment; units: Units }>();
    for (const [unit, affected] of units.each()) {
      const own = segments.get(unit);
      if (!own) continue;
      for (const segment of [{ platform: own.platform, version: null }, own]) {
        const key = segmentKey(segment);
        let group = groups.get(key);
        if (!group) groups.set(key, (group = { segment, units: createUnits() }));
        group.units.each().set(unit, affected);
      }
    }
    const sized = [...groups.values()]
      .map((x) => ({ ...x, totals: totalsOf(x.units) }))
      .filter((x) => (x.totals.people[0] ?? 0) >= LIMITS.minPeople)
      .sort((a, b) => b.units.size() - a.units.size() || segmentKey(a.segment).localeCompare(segmentKey(b.segment)));
    const shown = [
      ...sized.filter((x) => x.segment.version === null).slice(0, LIMITS.platforms),
      ...sized.filter((x) => x.segment.version !== null).slice(0, LIMITS.versions),
    ];
    const z = criticalValue(LOOKS * shown.length);
    return {
      rows: shown.map((x) => ({ ...x.segment, ...compare(x.totals, { worseWhen: "higher", z }) })),
      omitted: groups.size - shown.length,
    };
  };

  const issuesOf = (units: Units, found: ReadonlyMap<string, Set<number>>, startedAt: number): IncidentImpact["issues"] => {
    const totals = createTotals(units);
    const candidates = [...found]
      .map(([id, hits]) => ({ id, totals: totals(hits) }))
      .filter((x) => x.totals.affected[0]! >= LIMITS.minAffected)
      .sort((a, b) => b.totals.affected[0]! - a.totals.affected[0]! || a.id.localeCompare(b.id));
    const z = criticalValue(LOOKS * candidates.length);
    return candidates
      .map((x) => ({ id: x.id, compared: compare(x.totals, { worseWhen: "higher", z, minChange: 0 }) }))
      .filter((x) => x.compared.result === "worse")
      .slice(0, LIMITS.issues)
      .map(({ id, compared }) => {
        const issue = q.issue.get(id) as { type: string; message: string; first_seen: number };
        return {
          id,
          type: issue.type.slice(0, TEXT),
          message: issue.message.slice(0, TEXT),
          isNew: issue.first_seen >= startedAt,
          people: compared.outage!.affected,
          share: compared.outage!.share,
          usualShare: compared.usual!.share,
        };
      });
  };

  const activityOf = (people: readonly number[], used: number): IncidentImpact["activity"] => {
    const [here = 0, ...before] = people;
    const usual = used > 0 ? rangeOf(before.slice(0, used)) : null;
    const state =
      !usual || usual.median < NOTICEABLE
        ? "unknown"
        : here === 0
          ? "stopped"
          : here < usual.median / 2 && here < usual.low
            ? "fewer"
            : "usual";
    return { state, people: here, usual };
  };

  const reachOf = (appId: string, from: number, failed: FailedRequests): IncidentImpact["reach"] => {
    if (!links.exists(appId) || from < now() - backendDays * DAY) return null;
    const found = links.reached(appId, failed.refs);
    const missing = failed.refs.filter((x) => !found.has(`${x.traceId}:${x.spanId}`));
    const notReceived = missing.filter((x) => x.propagated).length;
    return {
      failed: failed.count,
      reached: failed.refs.length - missing.length,
      notReceived,
      noContext: failed.noContext,
      unknown: missing.length - notReceived,
      notChecked: failed.count - failed.noContext - failed.refs.length,
    };
  };

  const read = (appId: string, row: Row): IncidentImpact => {
    const at = now();
    const outage = outageRow(row);
    const found = outageOf(outage);
    const joined = telemetry.join(appId, row.service_id);
    const isJoined = joined !== null && joined.requests.length > 0;
    const flows = joined?.flows ?? [];
    const limits: Limit[] = [...found.limits];
    if (row.in_maintenance === 1) limits.push("in_maintenance");

    const incident = {
      id: row.id,
      service: row.service,
      monitor: row.monitor,
      environment: row.environment,
      startedAt: row.started_at,
      endedAt: row.ended_at,
    };
    const join = { source: joined?.source ?? "none", requests: joined?.requests ?? [], sharedWith: joined?.sharedWith ?? [] };
    if (found.spans.length === 0) {
      const settlesAt = at + LIMITS.settleMs;
      return {
        incident,
        computedAt: at,
        settlesAt,
        window: { outage: [], before: null, after: null },
        days: [],
        join,
        evidence: { level: "not_measured", supports: [], against: [], limits: isJoined ? limits : [...limits, "no_join"] },
        activity: { state: "unknown", people: 0, usual: null },
        measures: [],
        latency: null,
        issues: [],
        segments: { measure: "errors", rows: [], omitted: 0 },
        reach: null,
        traces: [],
        releases: [],
        externalIncidents: [],
        otherIncidents: [],
        purchases: null,
      };
    }

    const whole = windowsOf(outage, found.spans, Infinity, false, at);
    const environment = environmentOf(appId, row.environment, extentOf(whole).to);
    if (environment.limit) limits.push(environment.limit);
    const scope: Scope = { each, appId, environment: environment.rows, personOf: createPeople() };
    const chosen = days.choose(scope, row.environment, extentOf(whole));
    if (chosen.mixed) limits.push("other_releases_before");
    const every = [0, ...chosen.used];
    const { cutMs, isCut, isBusy } = fitting(scope, found.spans, every, flows);
    if (isCut) limits.push("many_rows");
    const windows = isBusy ? windowsOf(outage, found.spans, cutMs, true, at) : whole;
    const oldest = Math.max(0, ...chosen.used);
    if (row.m_created === null || row.m_created > shift(extentOf(windows), oldest).from) limits.push("unwatched_days");

    const input = { scope, windows, days: every };
    const { errors, crashes, segments, issues } = readErrors(input, chosen.sessions);
    const requests = readRequests(input, matcherOf(joined?.requests ?? []));
    const counted: Counted[] = [
      ...(isJoined
        ? ([
            { measure: "service_failures", flow: null, units: requests.service.failures },
            { measure: "service_slow", flow: null, units: requests.service.slow },
          ] as const)
        : []),
      { measure: "other_failures", flow: null, units: requests.other.failures },
      { measure: "other_slow", flow: null, units: requests.other.slow },
      { measure: "errors", flow: null, units: errors },
      { measure: "crashes", flow: null, units: crashes },
      ...flows.map((flow) => ({ measure: "flow" as const, flow, units: readFlow(input, flow, at) })),
    ];
    const measures = measure(counted, { before: windows.before !== null, after: windows.after !== null });

    const { from, to } = { from: row.started_at, to: windows.outage.at(-1)!.to };
    const around = days.around(appId, row.environment, { from, to }, { id: row.id, serviceId: row.service_id }, chosen.sessions);
    const activity = activityOf(totalsOf(errors.outage).people, chosen.used.length);
    const settlesAt = (row.ended_at ?? at) + LIMITS.settleMs;
    const evidence = decide({
      measures,
      joined: isJoined,
      activity: activity.state,
      settled: row.ended_at !== null && at >= settlesAt,
      recovered: windows.after !== null,
      release: around.releases.length > 0,
      externalIncident: around.externalIncidents.length > 0,
      sharedHost: join.sharedWith.length > 0,
      otherServiceDown: around.otherIncidents.length > 0,
      limits,
    });

    const isByRequest = (measures.find((m) => m.measure === "service_failures")?.outage?.people ?? 0) >= LIMITS.minPeople;
    const buyers = countBuyers(scope, windows, 0);
    const usualBuyers = rangeOf(chosen.used.map((day) => countBuyers(scope, windows, day)));
    return {
      incident,
      computedAt: at,
      settlesAt,
      window: windows,
      days: chosen.list.map((day, i) => ({ ...day, ...shift(extentOf(windows), i + 1) })),
      join,
      evidence,
      activity,
      measures,
      latency: isJoined ? requests.latency : null,
      issues: issuesOf(errors.outage, issues, row.started_at),
      segments: isByRequest
        ? { measure: "service_failures", ...segmentsOf(requests.service.failures.outage, requests.segments) }
        : { measure: "errors", ...segmentsOf(errors.outage, segments) },
      reach: isJoined ? reachOf(appId, row.started_at, requests.failed) : null,
      traces: requests.traces,
      ...around,
      purchases: buyers + usualBuyers.high > 0 ? { buyers, usual: usualBuyers } : null,
    };
  };

  /** Null when there is no such incident. */
  const get = (appId: string, id: string): IncidentImpact | null => {
    const row = q.incident.get(appId, id) as Row | undefined;
    return row ? snapshot(db, () => read(appId, row)) : null;
  };

  /** The other way round: the incidents of the last days in which an issue happened. Only their times are compared. */
  const ofIssue = (appId: string, issueId: string): IssueServiceIncidents | null => {
    if (!q.known.get(appId, issueId)) return null;
    const [from, to] = [now() - ISSUE.days * DAY, now()];
    const incidents = (q.recent.all(appId, to, from) as IncidentRow[])
      .map((x) => {
        const span = { from: Math.max(from, x.started_at), to: Math.min(to, x.ended_at ?? to) };
        const { n } = q.during.get(issueId, span.from, span.to, x.environment) as { n: number };
        return { x, span, n };
      })
      .filter((x) => x.n > 0)
      .slice(0, ISSUE.shown);
    let [covered, until] = [0, from];
    for (const { span } of incidents.toSorted((a, b) => a.span.from - b.span.from)) {
      covered += Math.max(0, span.to - Math.max(span.from, until));
      until = Math.max(until, span.to);
    }
    return {
      days: ISSUE.days,
      occurrences: (q.all.get(issueId, from, to) as { n: number }).n,
      incidents: incidents.map(({ x, n }) => ({
        id: x.id,
        service: x.service,
        monitor: x.monitor,
        environment: x.environment,
        startedAt: x.started_at,
        endedAt: x.ended_at,
        occurrences: n,
      })),
      timeShare: Math.round((covered / (to - from)) * 10_000) / 10_000,
    };
  };

  return { get, ofIssue };
};
export type IncidentImpactReport = ReturnType<typeof createIncidentImpact>;
