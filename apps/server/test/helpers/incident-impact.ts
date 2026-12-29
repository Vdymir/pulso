// An app whose people do the same thing at the same hours every day, and a service that was down on one of them. Tests say
// what goes wrong, and to how many. The clock is fixed, by default just after midnight in UTC.
import { createApp } from "../../src/app.ts";
import { type DB, openDb, tx } from "../../src/db.ts";
import type { IncidentImpact, MeasureName } from "../../src/incident-impact-schemas.ts";

export const ADMIN = "adm_test";
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** A Tuesday. */
export const MIDNIGHT = Date.UTC(2026, 11, 29);
export const HOST = "api.example.invalid";
const MONITOR = {
  name: "health",
  url: `https://${HOST}/health`,
  method: "GET",
  intervalSeconds: 60,
  timeoutMs: 10_000,
  expectedStatus: ["200-299"],
  expectedText: null,
  maxRedirects: 0,
  failAfter: 3,
  recoverAfter: 2,
  paused: false,
};

export interface Day {
  people?: number;
  /** Of 1, how many people had each thing happen. */
  service?: number;
  other?: number;
  errors?: number;
  crashes?: number;
  buys?: number;
  slow?: number;
  /** Minutes from the start of the outage. */
  at?: number;
  environment?: string | null;
  version?: string | ((i: number) => string);
  platform?: string | ((i: number) => string);
  issue?: string;
  who?: string;
  app?: string;
}

export const world = async (options: { start?: number; lasts?: number; now?: number; db?: DB } = {}) => {
  const { start = MIDNIGHT - 15 * MINUTE, lasts = 30 * MINUTE, db = openDb(":memory:") } = options;
  const clock = { now: options.now ?? start + lasts + 2 * DAY };
  const app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.invalid", now: () => clock.now });
  const call = async (path: string, method = "GET", body?: unknown, token = ADMIN) => {
    const res = await app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
  };
  const appId = (await call("/api/apps", "POST", { name: "Shop" })).body.id as string;
  const base = `/api/apps/${appId}`;
  let next = 0;
  const id = (prefix: string) => `${prefix}-${++next}`;
  const insert = (table: string, row: Record<string, string | number | null>) =>
    void db
      .prepare(
        `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
          .map(() => "?")
          .join(", ")})`,
      )
      .run(...Object.values(row));

  const service = (name: string, more: { environment?: string; url?: string; since?: number } = {}) => {
    const { environment = "production", url = MONITOR.url, since = start - 60 * DAY } = more;
    const [serviceId, monitorId] = [id("service"), id("monitor")];
    const times = { created_at: since, updated_at: since };
    insert("services", { id: serviceId, app_id: appId, environment, name, ...times });
    const settings = JSON.stringify({ ...MONITOR, url });
    const monitor = { id: monitorId, app_id: appId, service_id: serviceId, name: "health", settings, interval_seconds: 60 };
    insert("monitors", { ...monitor, next_check_at: 0, conclusive_at: clock.now, state: "up", ...times });
    return { serviceId, monitorId, name, environment };
  };
  const main = service("checkout-api");
  const incident = (more: Record<string, string | number | null> = {}, of = main) => {
    const row = {
      id: id("incident"),
      app_id: appId,
      monitor_id: of.monitorId,
      service_id: of.serviceId,
      service: of.name,
      environment: of.environment,
      monitor: "health",
      target: 1,
      started_at: start,
      started_exact: 1,
      detected_at: start + 2 * MINUTE,
      last_ok_at: start - MINUTE,
      last_failure_at: start + lasts - MINUTE,
      failures: 30,
      reasons: '{"status":30}',
      in_maintenance: 0,
      ended_at: start + lasts,
      end_reason: "recovered",
      ...more,
    };
    insert("service_incidents", row);
    return row.id;
  };

  /** What people did on one day, `ago` days before the outage. The first ones are the ones that things happen to. */
  const day = (ago: number, more: Day = {}) => {
    const { people = 60, service = 0, other = 0, errors = 0, crashes = 0, buys = 0.5, slow = 0, at = 10 } = more;
    const { environment = "production", version = "1.0.0", platform = "ios", issue = "known", who = "u", app: to = appId } = more;
    const ts = start - ago * DAY + at * MINUTE;
    const pick = (value: string | ((i: number) => string), i: number) => (typeof value === "string" ? value : value(i));
    tx(db, () => {
      for (let i = 0; i < people; i++) {
        const common = {
          app_id: to,
          user_key: `${who}${i}`,
          platform: pick(platform, i),
          app_version: pick(version, i),
          environment,
        };
        const session = id("s");
        insert("sessions", { ...common, id: session, started_at: ts - MINUTE, last_seen: ts + 2 * MINUTE });
        const request = (host: string, code: number, value: number, trace: string | null) =>
          insert("perf", {
            ...common,
            id: id("p"),
            ts,
            name: "http.request",
            value,
            unit: "ms",
            attrs: JSON.stringify({ method: "GET", host, path: "/cart/:id", status: code }),
            trace_id: trace,
            span_id: trace && "00f067aa0ba902b7",
            status: code === 0 || code >= 500 ? "error" : "ok",
          });
        const isIn = (rate: number) => i < Math.round(rate * people);
        request(HOST, isIn(service) ? 503 : 200, isIn(slow) ? 9_000 : 100 + i, (++next).toString(16).padStart(32, "a"));
        request("cdn.example.invalid", isIn(other) ? 0 : 200, 50 + i, null);
        const event = { ...common, session_id: session, kind: "track", received_at: ts };
        insert("events", { ...event, id: id("e"), name: "checkout", ts });
        if (isIn(buys)) insert("events", { ...event, id: id("e"), name: "paid", ts: ts + 5 * MINUTE });
        if (isIn(errors) || isIn(crashes)) error(ts, { ...common, fatal: Number(isIn(crashes)) }, issue);
      }
    });
  };
  const issue = (name: string, message = "x", appOf = appId) => {
    const known = db.prepare("SELECT id FROM issues WHERE app_id = ? AND fingerprint = ?").get(appOf, name);
    if (known) return String(known.id);
    const row = { id: `issue-${name}`, app_id: appOf, fingerprint: name, type: "TypeError", message };
    insert("issues", { ...row, first_seen: start + 1, last_seen: start + 1 });
    return row.id;
  };
  const error = (ts: number, common: Record<string, string | number | null>, name: string) => {
    const issueId = issue(name, "x", String(common.app_id));
    db.prepare("UPDATE issues SET first_seen = MIN(first_seen, ?) WHERE id = ?").run(ts, issueId);
    insert("errors", { ...common, id: id("x"), issue_id: issueId, ts, type: "TypeError", message: "x", handled: 1 });
  };
  /** The days before, all alike unless `of` says otherwise. */
  const before = (days = 28, of: Day | ((ago: number) => Day) = {}) => {
    for (let ago = 1; ago <= days; ago++) day(ago, typeof of === "function" ? of(ago) : of);
  };
  const impact = async (incidentId: string) =>
    (await call(`${base}/service-incidents/${incidentId}/impact`)).body as IncidentImpact;
  const telemetry = (body: object, serviceId = main.serviceId) =>
    call(`${base}/services/${serviceId}/telemetry`, "PUT", { requests: [], flows: [], revision: 0, ...body });
  return {
    db,
    app,
    clock,
    call,
    appId,
    base,
    start,
    lasts,
    service,
    main,
    incident,
    insert,
    day,
    before,
    issue,
    impact,
    telemetry,
  };
};
export type World = Awaited<ReturnType<typeof world>>;

export const codes = (x: IncidentImpact) => x.evidence.against.map((a) => a.code);
export const measureOf = (x: IncidentImpact, name: MeasureName) => x.measures.find((m) => m.measure === name)!;
export const FLOW = { from: { kind: "track", name: "checkout" }, to: { kind: "track", name: "paid" }, withinMinutes: 60 };
