import { beforeEach, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { nowMillis } from "../src/util.ts";

const ADMIN = "adm_test";
const HOUR = 3_600_000;
let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;
let key: string;
let seq = 0;

const request = async (path: string) => {
  const res = await app.request(path, { headers: { authorization: `Bearer ${ADMIN}` } });
  return { status: res.status, body: (await res.json()) as any };
};
const report = async (query = "") => (await request(`/api/apps/${appId}/performance/releases?days=7${query}`)).body;

interface Group {
  version?: string | null;
  platform?: string;
  update?: string;
  users: number;
  /** Milliseconds of the fastest user. Each user after it is 1% slower. */
  ms: number;
  name?: string;
  unit?: string;
  attrs?: Record<string, string>;
  /** Hours ago. */
  at?: number;
  /** Measurements of each user. */
  each?: number;
}
/** One measurement of `ms` per user, spread over a few percent, sent through the real endpoint. */
const measure = async (o: Group) => {
  const events = Array.from({ length: o.users * (o.each ?? 1) }, (_, i) => ({
    id: `p${++seq}`,
    kind: "perf",
    name: o.name ?? "app.start",
    unit: o.unit ?? "ms",
    value: o.ms * (1 + (i % o.users) / 100),
    ts: nowMillis() - (o.at ?? 2) * HOUR,
    anonymousId: `${o.platform ?? "ios"}-${o.version}-${o.update}-${i % o.users}`,
    ctx: {
      platform: o.platform ?? "ios",
      ...(o.version === null ? {} : { appVersion: o.version ?? "1.0.0" }),
      ...(o.update === undefined ? {} : { updateId: o.update }),
    },
    attrs: { type: "cold", ...o.attrs },
  }));
  for (let i = 0; i < events.length; i += 200) {
    const res = await app.request(`/v1/ingest?key=${key}`, {
      method: "POST",
      body: JSON.stringify({ events: events.slice(i, i + 200) }),
    });
    expect(await res.json()).toMatchObject({ rejected: 0 });
  }
};
const verdicts = (platform: any) =>
  platform.releases.map((r: any) => [r.version, r.comparison.verdict, r.comparison.baseline] as const);

beforeEach(async () => {
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
  const res = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ name: "Demo" }),
  });
  ({ id: appId, publicKey: key } = (await res.json()) as { id: string; publicKey: string });
});

it("judges each version against the closest older one of its platform", async () => {
  await measure({ version: "1.9.0", users: 40, ms: 1000 });
  await measure({ version: "1.10.0", users: 40, ms: 1500 });
  await measure({ version: "1.11.0", users: 40, ms: 1500 });
  await measure({ version: "1.12.0", users: 40, ms: 900 });
  await measure({ version: "1.10.0", users: 40, ms: 1000, platform: "android", each: 2 });
  const body = await report();
  expect(body).toMatchObject({ metric: "app.start", sampled: false, thresholds: { minUsers: 30, minChange: 0.05 } });
  const [ios, android] = body.platforms;
  expect(android).toMatchObject({ platform: "android", samples: 80, regressions: 0 });
  expect(verdicts(android)).toEqual([["1.10.0", "baseline", null]]);
  expect(android.releases[0]).toMatchObject({ users: 40, samples: 80, source: "sdk_init" });
  expect(ios.regressions).toBe(1);
  expect(verdicts(ios)).toEqual([
    ["1.12.0", "improved", "1.11.0"],
    ["1.11.0", "stable", "1.10.0"],
    ["1.10.0", "regressed", "1.9.0"],
    ["1.9.0", "baseline", null],
  ]);
  expect(ios.releases[2].comparison.change).toBeCloseTo(0.5, 3);
});

it("needs enough users, not enough measurements, and skips small versions as the baseline", async () => {
  await measure({ version: "1.0.0", users: 40, ms: 1000 });
  await measure({ version: "1.1.0", users: 5, ms: 3000, each: 20 });
  await measure({ version: "1.2.0", users: 40, ms: 2000 });
  expect(verdicts((await report()).platforms[0])).toEqual([
    ["1.2.0", "regressed", "1.0.0"],
    ["1.1.0", "insufficient", "1.0.0"],
    ["1.0.0", "baseline", null],
  ]);
});

it("does not call a small change a regression, however many users have it", async () => {
  await measure({ version: "1.0.0", users: 300, ms: 1000 });
  await measure({ version: "1.1.0", users: 300, ms: 1030 });
  expect((await report()).platforms[0].releases[0].comparison).toEqual({ baseline: "1.0.0", verdict: "stable", change: 0.03 });
});

it("never compares app starts that count from different moments", async () => {
  await measure({ version: "1.0.0", users: 40, ms: 500 });
  await measure({ version: "2.0.0", users: 40, ms: 1500, attrs: { source: "process" } });
  await measure({ version: "2.0.0", users: 10, ms: 400, attrs: { source: "sdk_init" } });
  await measure({ version: "2.1.0", users: 40, ms: 1500, attrs: { source: "process" } });
  await measure({ version: "2.1.0", users: 40, ms: 100, attrs: { type: "warm" } });
  const [ios] = (await report()).platforms;
  expect(verdicts(ios)).toEqual([
    ["2.1.0", "stable", "2.0.0"],
    ["2.0.0", "incomparable", "1.0.0"],
    ["1.0.0", "baseline", null],
  ]);
  expect(ios.releases.map((r: any) => [r.source, r.samples])).toEqual([
    ["process", 40],
    ["process", 40],
    ["sdk_init", 40],
  ]);
});

it("compares the over-the-air updates of a version in the order they appeared", async () => {
  // The first update was already out before the period, and it is the last one seen inside it.
  await measure({ version: "1.0.0", update: "a", users: 1, ms: 1000, at: 24 * 20 });
  await measure({ version: "1.0.0", update: "b", users: 40, ms: 1600, at: 30 });
  await measure({ version: "1.0.0", update: "a", users: 40, ms: 1000, at: 5 });
  await measure({ version: "0.9.0", update: "z", users: 40, ms: 1000 });
  const [ios] = (await report()).platforms;
  expect(ios.releases[0].updates.map((u: any) => [u.updateId, u.users, u.comparison.verdict, u.comparison.baseline])).toEqual([
    ["b", 40, "regressed", "a"],
    ["a", 40, "baseline", null],
  ]);
  // The bundle a version shipped with is not an update to compare.
  expect(ios.releases[1]).toMatchObject({ version: "0.9.0", updates: [] });
});

it("reports another time measurement, and lists measurements without a version apart", async () => {
  await measure({ name: "screen.load", version: "1.0.0", users: 40, ms: 200 });
  await measure({ name: "screen.load", version: "1.1.0", users: 40, ms: 400 });
  await measure({ name: "screen.load", version: null, users: 40, ms: 900 });
  await measure({ name: "bundle", unit: "bytes", version: "1.0.0", users: 40, ms: 900 });
  const [ios] = (await report("&name=screen.load")).platforms;
  expect(verdicts(ios)).toEqual([
    ["1.1.0", "regressed", "1.0.0"],
    ["1.0.0", "baseline", null],
    ["unknown", "insufficient", null],
  ]);
  expect(ios.releases[0].source).toBeNull();
  // Higher is only worse for times.
  expect((await report("&name=bundle")).platforms).toEqual([]);
  expect((await report("&name=nothing")).platforms).toEqual([]);
  expect((await request(`/api/apps/${appId}/performance/releases?name=${"x".repeat(121)}`)).status).toBe(400);
  expect((await request("/api/apps/missing/performance/releases")).status).toBe(404);
});
