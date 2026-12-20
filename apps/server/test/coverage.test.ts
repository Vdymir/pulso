import { expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { nowMillis } from "../src/util.ts";

const ADMIN = "adm_test";

it("reports how much of the period's data can be attributed to users and purchases", async () => {
  const db = openDb(":memory:");
  const app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const call = async (path: string, init: RequestInit = {}) =>
    (await (await app.request(path, { ...init, headers: { authorization: `Bearer ${ADMIN}` } })).json()) as any;
  const { id } = await call("/api/apps", { method: "POST", body: JSON.stringify({ name: "Coverage" }) });
  const ts = nowMillis() - 3_600_000;
  const session = db.prepare("INSERT INTO sessions (app_id, id, user_key, started_at, last_seen) VALUES (?,?,?,?,?)");
  session.run(id, "s1", "alice", ts, ts);
  session.run(id, "s2", "anon:device", ts, ts);
  session.run(id, "s3", null, ts, ts);
  const event = db.prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key) VALUES (?,?,?,?,?,?,?)");
  event.run("e1", id, "track", "open", ts, ts, "alice");
  event.run("e2", id, "track", "open", ts, ts, null);
  const purchase = db.prepare(
    "INSERT INTO revenue_events (id, app_id, type, user_key, price_usd, ts, environment, raw, received_at) VALUES (?,?,?,?,?,?,?,?,?)",
  );
  purchase.run("r1", id, "INITIAL_PURCHASE", "alice", 9.99, ts, "PRODUCTION", "{}", ts);
  purchase.run("r2", id, "INITIAL_PURCHASE", "$RCAnonymousID:x", 9.99, ts, "PRODUCTION", "{}", ts);
  purchase.run("r3", id, "INITIAL_PURCHASE", "alice", 9.99, ts, "SANDBOX", "{}", ts);

  const overview = await call(`/api/apps/${id}/overview?days=7`);
  expect(overview.coverage).toEqual({
    sessions: 3,
    sessionsWithUser: 2,
    users: 2,
    identifiedUsers: 1,
    events: 2,
    eventsWithUser: 1,
    revenueEvents: 2,
    linkedRevenueEvents: 1,
  });
  expect(overview.kpis.activeUsers).toBe(2);
  const revenue = await call(`/api/apps/${id}/revenue?days=7`);
  expect(revenue.coverage).toEqual({ revenueEvents: 2, linkedRevenueEvents: 1 });
  const sandbox = await call(`/api/apps/${id}/revenue?days=7&sandbox=1`);
  expect(sandbox.coverage).toEqual({ revenueEvents: 3, linkedRevenueEvents: 2 });
});
