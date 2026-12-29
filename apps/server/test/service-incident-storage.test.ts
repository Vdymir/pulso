// How long incidents are kept, and what happens to monitors that were down before Pulso wrote them down.
import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { openDb } from "../src/db.ts";
import { watch, watchedService } from "./helpers/incidents.ts";
import { MINUTE, monitorServer, SECOND, START, status } from "./helpers/monitors.ts";

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("storage", () => {
  it("deletes what is older than the history of the monitors, and never what is open", async () => {
    const s = await watchedService({ historyDays: 7 });
    s.down();
    await s.run(4 * MINUTE);
    s.up();
    await s.run(3 * MINUTE);
    s.clock.now += 2 * HOUR;
    s.down();
    await s.run(4 * MINUTE);
    const prune = () => Effect.runPromise(s.app.pruneMonitors);
    await prune();
    expect(s.count("service_incidents")).toBe(2);
    s.clock.now += 9 * DAY;
    await prune();
    expect(await s.incidents()).toMatchObject([{ state: "unknown" }]);
  });

  it("adopts the monitors of a version without incidents once, with the times that are known", async () => {
    const s = await watchedService();
    const long = await s.monitor(s.appId, s.serviceId, { name: "long" });
    const fine = await s.monitor(s.appId, s.serviceId, { name: "fine", url: "https://ok.example.invalid/" });
    s.network.serve = ({ url }) => status(url.host.startsWith("ok") || s.clock.now < START + 5 * MINUTE ? 200 : 500);
    await s.run(40 * MINUTE);
    // Only the last 20 results of `long` are kept, and one of `health` went well not long ago.
    s.network.serve = ({ url }) => status(url.host.startsWith("ok") ? 200 : 500);
    s.db.exec("PRAGMA foreign_keys = OFF");
    for (const table of [
      "certificate_notices",
      "service_incident_notices",
      "service_incident_events",
      "service_incidents",
      "maintenance_windows",
    ])
      s.db.exec(`DROP TABLE ${table}`);
    s.db.exec("ALTER TABLE monitors DROP COLUMN streak_since");
    s.db.prepare("UPDATE monitors SET failures = 10, state_since = ? WHERE id = ?").run(s.clock.now - 8 * MINUTE, s.id);
    const path = `${process.env.TMPDIR ?? "/tmp"}/pulso-incidents-${s.id}.db`;
    try {
      s.db.exec(`VACUUM INTO '${path}'`);
      const db = openDb(path);
      const next = watch(await monitorServer({ db, clock: s.clock }), s);
      const found = (await next.incidents()) as any[];
      const at = (id: string) => found.find((x) => x.monitorId === id);
      expect(found).toHaveLength(2);
      expect(at(fine.id)).toBeUndefined();
      expect(at(s.id)).toMatchObject({ state: "down", startedExact: true, failures: 10 });
      expect(at(s.id).startedAt).toBe(at(s.id).lastFailureAt - 9 * MINUTE);
      // It fell before anything that is kept: what is known is when it was confirmed, and it began then or before.
      expect(at(long.id)).toMatchObject({ state: "down", startedExact: false, startedAt: START + 7 * MINUTE + SECOND });
      expect(at(long.id).failures).toBeGreaterThan(20);
      await monitorServer({ db, clock: s.clock });
      expect(next.count("service_incidents")).toBe(2);
      next.up();
      await next.run(3 * MINUTE);
      expect(await next.list()).toMatchObject({ open: 0 });
      db.close();
    } finally {
      await Bun.$`rm -f ${["", "-wal", "-shm"].map((suffix) => path + suffix)}`.quiet();
    }
  });
});
