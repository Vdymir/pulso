import { beforeEach, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { DAY, nowMillis } from "../src/util.ts";

const ADMIN = "adm_test";
let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;
let n = 0;

const get = async (path: string) =>
  (await (await app.request(`/api/apps/${appId}/${path}`, { headers: { authorization: `Bearer ${ADMIN}` } })).json()) as any;

const issue = (id: string, status = "open") =>
  db
    .prepare(
      "INSERT INTO issues (id, app_id, fingerprint, type, message, first_seen, last_seen, status) VALUES (?,?,?,?,?,?,?,?)",
    )
    .run(id, appId, id, `${id}Error`, "boom", 0, 0, status);
const error = (issueId: string, user: string | null, ts: number) =>
  db
    .prepare("INSERT INTO errors (id, app_id, issue_id, ts, type, message, fatal, handled, user_key) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(`x${n++}`, appId, issueId, ts, "Error", "boom", 0, 1, user);
const revenue = (
  user: string,
  type: string,
  price: number,
  ts: number,
  expires: number | null,
  environment = "PRODUCTION",
  product = "pro_monthly",
) =>
  db
    .prepare(
      `INSERT INTO revenue_events (id, app_id, type, user_key, product_id, price_usd, ts, purchased_at, expiration_at, environment, raw, received_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(`r${n++}`, appId, type, user, product, price, ts, ts, expires, environment, "{}", ts);

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Payers" }),
  });
  appId = ((await res.json()) as { id: string }).id;
});

it("separates historical buyers from subscribers active when the error happened", async () => {
  const now = nowMillis();
  const at = now - 2 * DAY;
  issue("checkout");
  // active: monthly subscription covering the error.
  revenue("active", "INITIAL_PURCHASE", 9.99, at - 5 * DAY, at + 25 * DAY);
  // lapsed: bought a year ago, expired long before the error.
  revenue("lapsed", "INITIAL_PURCHASE", 9.99, at - 365 * DAY, at - 335 * DAY);
  // refunded: the paid period covered the error but was refunded before it.
  revenue("refunded", "INITIAL_PURCHASE", 9.99, at - 5 * DAY, at + 25 * DAY);
  revenue("refunded", "CANCELLATION", -9.99, at - DAY, at - DAY);
  // later: bought only after the error.
  revenue("later", "INITIAL_PURCHASE", 9.99, at + DAY, at + 31 * DAY);
  // lifetime: one-time purchase, a buyer but not a subscriber.
  revenue("lifetime", "NON_RENEWING_PURCHASE", 49.99, at - 10 * DAY, null, "PRODUCTION", "lifetime");
  // trial and sandbox purchases are not buyers.
  revenue("trial", "INITIAL_PURCHASE", 0, at - DAY, at + 6 * DAY);
  revenue("sandbox", "INITIAL_PURCHASE", 9.99, at - DAY, at + 29 * DAY, "SANDBOX");
  for (const user of ["active", "lapsed", "refunded", "later", "lifetime", "trial", "sandbox", "free"])
    error("checkout", user, at);
  error("checkout", null, at);
  error("checkout", null, at);

  const [alert, ...rest] = await get("payer-alerts?days=7");
  expect(rest).toEqual([]);
  expect(alert).toEqual({
    id: "checkout",
    type: "checkoutError",
    users: 5,
    buyers: 5,
    activeSubscribers: 1,
    affectedUsers: 8,
    events: 10,
    identifiedEvents: 8,
    identifiedShare: 0.8,
  });

  const detail = await get("issues/checkout?days=7");
  expect(detail.activeSubscribers).toBe(1);
  expect(detail.identifiedShare).toBe(0.8);
});

it("ranks issues by active subscribers and skips issues without buyers or already resolved", async () => {
  const now = nowMillis();
  const at = now - DAY;
  issue("lapsedOnly");
  issue("subscriber");
  issue("freeOnly");
  issue("resolved", "resolved");
  revenue("sub", "INITIAL_PURCHASE", 4.99, at - DAY, at + 29 * DAY);
  for (const user of ["old1", "old2", "old3"]) revenue(user, "INITIAL_PURCHASE", 4.99, at - 200 * DAY, at - 170 * DAY);
  for (const user of ["old1", "old2", "old3"]) error("lapsedOnly", user, at);
  error("subscriber", "sub", at);
  error("freeOnly", "free", at);
  error("resolved", "sub", at);
  const alerts = await get("payer-alerts?days=7");
  expect(alerts.map((a: any) => [a.id, a.activeSubscribers, a.buyers])).toEqual([
    ["subscriber", 1, 1],
    ["lapsedOnly", 0, 3],
  ]);
});
