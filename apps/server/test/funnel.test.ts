import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { userProgress } from "../src/funnel.ts";
import { nowMillis } from "../src/util.ts";

const steps = ["A", "B", "C"];
const progress = (events: [string, number][], windowMs = 10) =>
  userProgress(
    events.map(([name, ts]) => ({ name, ts })),
    steps,
    windowMs,
  );

describe("userProgress", () => {
  it("keeps the furthest step when a retry starts after the window expired", () => {
    expect(
      progress([
        ["A", 0],
        ["B", 1],
        ["A", 11],
      ]),
    ).toEqual({ reached: 2, times: [0, 1] });
  });

  it("completes through an overlapping retry that started inside an earlier window", () => {
    expect(
      progress([
        ["A", 0],
        ["A", 9],
        ["B", 12],
        ["C", 15],
      ]),
    ).toEqual({ reached: 3, times: [9, 12, 15] });
  });

  it("never combines steps from different attempts", () => {
    // B belongs only to the first attempt and C only fits the second one's window.
    expect(
      progress([
        ["A", 0],
        ["B", 5],
        ["A", 8],
        ["C", 15],
      ]),
    ).toEqual({ reached: 2, times: [0, 5] });
  });

  it("requires steps in order and inside the window", () => {
    expect(
      progress([
        ["B", 0],
        ["A", 1],
        ["C", 2],
      ]).reached,
    ).toBe(1);
    expect(
      progress([
        ["A", 0],
        ["B", 11],
      ]).reached,
    ).toBe(1);
    expect(progress([["C", 0]]).reached).toBe(0);
  });

  it("counts equal timestamps in arrival order and ignores duplicates", () => {
    expect(
      progress([
        ["A", 5],
        ["A", 5],
        ["B", 5],
        ["B", 5],
        ["C", 5],
      ]),
    ).toEqual({ reached: 3, times: [5, 5, 5] });
    expect(
      progress([
        ["B", 5],
        ["A", 5],
      ]).reached,
    ).toBe(1);
  });

  it("reports the earliest attempt among those that went furthest", () => {
    expect(
      progress([
        ["A", 0],
        ["B", 2],
        ["A", 20],
        ["B", 21],
      ]).times,
    ).toEqual([0, 2]);
  });
});

describe("POST /api/apps/:appId/funnel", () => {
  const ADMIN = "adm_test";
  let db: DB;
  let app: ReturnType<typeof createApp>;
  let appId: string;
  beforeEach(async () => {
    db = openDb(":memory:");
    app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
    const res = await app.request("/api/apps", {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}` },
      body: JSON.stringify({ name: "Funnel" }),
    });
    appId = ((await res.json()) as { id: string }).id;
  });

  it("counts each user at their maximum valid progress", async () => {
    const base = nowMillis() - 6 * 3_600_000;
    const H = 3_600_000;
    let n = 0;
    const insert = (user: string, name: string, offset: number) =>
      db
        .prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key) VALUES (?,?,?,?,?,?,?)")
        .run(`e${n++}`, appId, "track", name, base + offset, base + offset, user);
    // u1: A, B, then a late A retry. Before the fix the retry erased B.
    insert("u1", "A", 0);
    insert("u1", "B", 1 * H);
    insert("u1", "A", 2 * H);
    // u2: a second A inside the window lets the user finish the funnel.
    insert("u2", "A", 0);
    insert("u2", "A", 0.9 * H);
    insert("u2", "B", 1.2 * H);
    insert("u2", "C", 1.5 * H);
    const res = await app.request(`/api/apps/${appId}/funnel`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}` },
      body: JSON.stringify({ steps, windowHours: 1, days: 2 }),
    });
    const body = (await res.json()) as { users: number; conversion: number; medianSecFromPrev: number | null }[];
    expect(body.map((s) => s.users)).toEqual([2, 2, 1]);
    expect(body[2]?.conversion).toBe(0.5);
    expect(body[2]?.medianSecFromPrev).toBe(0.3 * 3600);
  });
});
