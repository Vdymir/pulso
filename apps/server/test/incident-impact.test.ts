import { describe, expect, it } from "bun:test";
import { contracts } from "../src/protocol.ts";
import { codes, DAY, FLOW, HOUR, measureOf, MIDNIGHT, MINUTE, world } from "./helpers/incident-impact.ts";

describe("impact of a service incident", () => {
  it("sees an outage that reached the apps, and only through its service", async () => {
    const w = await world();
    await w.telemetry({ flows: [FLOW] });
    w.before();
    w.day(0, { service: 0.5, errors: 0.4, buys: 0, issue: "down" });
    const x = await w.impact(w.incident());
    expect(contracts.incidentImpact.parse(x)).toEqual(x);
    expect(x.evidence).toEqual({
      level: "service_only",
      supports: ["service_failures", "errors", "flow", "other_requests_steady"],
      against: [],
      limits: [],
    });
    expect(x.join).toMatchObject({ source: "monitors", requests: [{ host: "api.example.invalid", path: null }] });
    expect(measureOf(x, "service_failures")).toMatchObject({
      outage: { people: 60, affected: 30, share: 0.5 },
      usual: { people: 14 * 60, affected: 0, days: 14 },
      result: "worse",
      before: "insufficient",
    });
    expect(measureOf(x, "other_failures").result).toBe("no_clear_change");
    expect(measureOf(x, "flow")).toMatchObject({ worseWhen: "lower", outage: { share: 0 }, usual: { share: 0.5 } });
    expect(x.issues).toEqual([
      { id: "issue-down", type: "TypeError", message: "x", isNew: true, people: 24, share: 0.4, usualShare: 0 },
    ]);
    expect(x.traces).toHaveLength(5);
    // Four Mondays, like the one when it began, and then the newest days.
    expect(x.days.filter((d) => d.used)).toHaveLength(14);
    expect([7, 14, 21, 28, 1, 11, 12].map((ago) => x.days[ago - 1]!.used)).toEqual([true, true, true, true, true, true, false]);
    expect(JSON.stringify(x)).not.toContain('"u1"');
  });

  it("says that nothing rose only when there was enough to see it", async () => {
    const w = await world();
    w.before(28, { people: 150 });
    w.day(0, { people: 150 });
    const id = w.incident();
    expect((await w.impact(id)).evidence).toMatchObject({ level: "no_rise", supports: [], against: [] });
    // The same data, while the telemetry of whoever was offline may still come.
    w.clock.now = w.start + w.lasts + HOUR;
    expect((await w.impact(id)).evidence).toMatchObject({ level: "not_measured", limits: ["no_flows", "still_arriving"] });
  });

  it("does not give a percentage of a few people the weight of many", async () => {
    const w = await world();
    w.before(28, { people: 12 });
    w.day(0, { people: 12, service: 0.5 });
    const x = await w.impact(w.incident());
    expect(x.evidence).toMatchObject({ level: "not_measured", limits: ["no_flows", "few_people"] });
    expect(x.segments).toMatchObject({ rows: [], omitted: 2 });
  });

  it("doubts a rise that began before, one that goes on, and one that every request had", async () => {
    const early = await world();
    early.before(28, (ago) => ({ at: ago % 2 ? 10 : -10 }));
    for (let ago = 1; ago <= 28; ago++) early.day(ago, { at: ago % 2 ? -10 : 10, who: "v" });
    early.day(0, { service: 0.5 });
    early.day(0, { service: 0.5, at: -10, who: "v" });
    const began = await early.impact(early.incident());
    expect([began.evidence.level, codes(began)]).toEqual(["service_requests", ["began_before"]]);

    const late = await world();
    for (const at of [10, 50]) late.before(28, { at, who: `w${at}-` });
    late.day(0, { service: 0.5 });
    late.day(0, { service: 0.5, at: 50, who: "w50-" });
    const goesOn = await late.impact(late.incident());
    expect([goesOn.evidence.level, codes(goesOn)]).toEqual(["service_requests", ["goes_on_after"]]);

    const shared = await world();
    shared.before();
    shared.day(0, { service: 0.5, other: 0.5 });
    const both = await shared.impact(shared.incident());
    expect([both.evidence.level, codes(both)]).toEqual(["service_requests", ["other_requests_too"]]);
  });

  it("keeps the strongest level from an outage with a release or an external incident", async () => {
    const w = await world();
    w.before();
    w.day(0, { service: 0.5, version: (i) => (i % 5 === 0 ? "2.0.0" : "1.0.0") });
    const id = w.incident();
    const x = await w.impact(id);
    expect(x.releases).toEqual([{ kind: "version", name: "2.0.0", platform: "ios", at: null }]);
    expect([x.evidence.level, x.evidence.against]).toEqual(["service_requests", [{ code: "release", blocks: true }]]);
    const outside = { title: "CDN", startedAt: w.start, endedAt: w.start + HOUR };
    expect((await w.call(`${w.base}/external-incidents`, "POST", outside)).status).toBe(201);
    expect(codes(await w.impact(id))).toEqual(["release", "external_incident"]);
  });

  it("calls it a coincidence without anything that ties it to the service", async () => {
    const w = await world();
    w.before(28, { errors: 0.02 });
    w.day(0, { errors: 0.5 });
    const steady = await w.impact(w.incident());
    expect([steady.evidence.level, codes(steady)]).toEqual(["same_time", ["service_requests_steady"]]);
    const gone = await w.impact(w.incident({ monitor_id: null, service_id: null }));
    expect([gone.evidence.level, gone.join.source]).toEqual(["same_time", "none"]);
    expect(gone.evidence.limits).toContain("no_join");
    expect(gone.measures.map((m) => m.measure)).not.toContain("service_failures");
  });

  it("does not take what every Saturday has for an impact", async () => {
    // A Saturday, when fewer people buy and more requests fail.
    const w = await world({ start: MIDNIGHT - 3 * DAY + 12 * HOUR });
    await w.telemetry({ flows: [FLOW] });
    const saturday = { service: 0.2, errors: 0.2, buys: 0.2 };
    w.before(28, (ago) => (ago % 7 === 0 ? saturday : {}));
    w.day(0, saturday);
    expect((await w.impact(w.incident())).evidence).toMatchObject({ level: "not_measured", supports: [] });
  });

  it("does not take silence for health", async () => {
    const w = await world();
    w.before();
    const id = w.incident();
    const silent = await w.impact(id);
    expect(silent.activity).toMatchObject({ state: "stopped", people: 0, usual: { median: 60 } });
    expect(silent.evidence).toMatchObject({ level: "not_measured", supports: [] });
    expect(silent.evidence.limits).toContain("telemetry_stopped");
    w.day(0, { people: 20 });
    expect((await w.impact(id)).evidence.limits).toContain("fewer_people");
    // Their telemetry came later, with the time when it happened.
    w.day(0, { people: 40, service: 1, who: "late" });
    expect((await w.impact(id)).evidence.level).toBe("service_only");
  });
});

describe("when an outage is measured", () => {
  it("looks at an open incident at fixed moments", async () => {
    const w = await world();
    w.before(28, { at: 2 });
    w.day(0, { service: 0.5, at: 2 });
    const open = { ended_at: null, end_reason: null };
    const id = w.incident(open);
    const at = async (minutes: number) => {
      w.clock.now = w.start + minutes * MINUTE;
      w.db.prepare("UPDATE monitors SET conclusive_at = ?").run(w.clock.now);
      return w.impact(id);
    };
    expect((await at(4)).evidence).toMatchObject({ level: "not_measured", limits: ["too_soon"] });
    const first = await at(6);
    expect(first.window.outage).toEqual([{ from: w.start, to: w.start + 5 * MINUTE }]);
    expect((await at(14)).measures).toEqual(first.measures);
    expect((await at(16)).window.outage[0]!.to).toBe(w.start + 15 * MINUTE);
    expect(first.evidence).toMatchObject({ level: "service_only" });
    expect(first.evidence.limits).toContain("still_arriving");
  });

  it("leaves out the time up and the time that nobody looked", async () => {
    const w = await world({ lasts: 3 * HOUR });
    const id = w.incident({ reopened: 1, up_ms: 20 * MINUTE, unobserved_ms: 30 * MINUTE, in_maintenance: 1 });
    const event = (minutes: number, kind: string, details: object | null = null) =>
      w.insert("service_incident_events", {
        incident_id: id,
        at: w.start + minutes * MINUTE,
        kind,
        details: details && JSON.stringify(details),
      });
    event(20, "recovered");
    event(40, "reopened");
    event(90, "unobserved", { from: w.start + 60 * MINUTE });
    event(180, "recovered");
    // People had trouble only while it was up again, which is not part of the outage.
    w.before(28, { at: 30 });
    w.day(0, { service: 1, at: 30 });
    const x = await w.impact(id);
    const minutes = x.window.outage.map((s) => [(s.from - w.start) / MINUTE, (s.to - w.start) / MINUTE]);
    expect(minutes).toEqual([
      [0, 20],
      [40, 60],
      [90, 180],
    ]);
    expect(x.evidence.level).toBe("not_measured");
    expect(x.evidence.limits).toEqual(expect.arrayContaining(["not_observed", "in_maintenance", "few_people"]));
    expect(x.evidence.limits).not.toContain("imprecise_times");
  });

  it("measures the first day of a long one, and says it", async () => {
    const w = await world({ lasts: 5 * DAY });
    const x = await w.impact(w.incident());
    expect(x.window.outage).toEqual([{ from: w.start, to: w.start + DAY }]);
    expect(x.evidence.limits).toContain("first_hours");
  });

  it("leaves out the days that are not like it, and says why", async () => {
    const w = await world();
    w.before(28, (ago) => (ago === 8 ? { version: "0.1.0" } : {}));
    w.db.prepare("DELETE FROM sessions WHERE started_at BETWEEN ? AND ?").run(w.start - 7 * DAY, w.start - 7 * DAY + HOUR);
    w.day(0);
    const x = await w.impact(w.incident());
    expect(x.days[6]).toMatchObject({ used: false, reason: "no_data" });
    expect(x.days[26]).toMatchObject({ used: false, reason: "not_needed" });

    const other = w.service("search", { url: "https://search.example.invalid" });
    const shifted = (ago: number) => ({ started_at: w.start - ago * DAY, ended_at: w.start - ago * DAY + HOUR });
    const id = w.incident({ id: "main" });
    w.incident(shifted(1), other);
    const window = { app_id: w.appId, service_id: other.serviceId, created_at: 0, updated_at: 0 };
    w.insert("maintenance_windows", { ...window, id: "w", starts_at: w.start - 2 * DAY, ends_at: w.start - 2 * DAY + HOUR });
    const outside = { app_id: w.appId, id: "e", title: "x", created_at: 0, updated_at: 0 };
    w.insert("external_incidents", { ...outside, started_at: w.start - 3 * DAY, ended_at: w.start - 3 * DAY + HOUR });
    // One of another environment does not count.
    w.incident(shifted(4), w.service("staging-api", { environment: "staging" }));
    const { days } = await w.impact(id);
    expect([1, 2, 3, 4, 8].map((ago) => days[ago - 1]!.reason)).toEqual([
      "incident",
      "maintenance",
      "external_incident",
      null,
      "other_release",
    ]);
  });
});
