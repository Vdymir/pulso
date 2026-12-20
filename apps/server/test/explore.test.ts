import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { matchesFilter, type PathNode } from "../src/explore.ts";
import { openProgress } from "../src/funnel.ts";
import { nowMillis } from "../src/util.ts";

const ADMIN = "adm_test";
const H = 3_600_000;

describe("matchesFilter", () => {
  const props = { plan: "pro", price: 9.99, trial: true, nested: { a: 1 } };
  it("compares as strings and numbers", () => {
    expect(matchesFilter(props, { property: "plan", op: "eq", value: "pro" })).toBe(true);
    expect(matchesFilter(props, { property: "trial", op: "eq", value: true })).toBe(true);
    expect(matchesFilter(props, { property: "price", op: "eq", value: "9.99" })).toBe(true);
    expect(matchesFilter(props, { property: "plan", op: "contains", value: "PR" })).toBe(true);
    expect(matchesFilter(props, { property: "price", op: "gt", value: 5 })).toBe(true);
    expect(matchesFilter(props, { property: "price", op: "lt", value: 5 })).toBe(false);
    expect(matchesFilter(props, { property: "plan", op: "gt", value: 5 })).toBe(false);
    expect(matchesFilter(props, { property: "nested", op: "eq", value: '{"a":1}' })).toBe(true);
  });
  it("treats a missing property as not equal and not existing", () => {
    expect(matchesFilter(props, { property: "coupon", op: "neq", value: "x" })).toBe(true);
    expect(matchesFilter(null, { property: "coupon", op: "not_exists" })).toBe(true);
    expect(matchesFilter(null, { property: "coupon", op: "exists" })).toBe(false);
    expect(matchesFilter(null, { property: "coupon", op: "eq", value: "" })).toBe(false);
    expect(matchesFilter({ toString: "x" }, { property: "valueOf", op: "exists" })).toBe(false);
  });
});

describe("openProgress", () => {
  const steps = ["A", "B", "C"];
  const run = (events: [string, number][]) =>
    openProgress(
      events.map(([name, ts]) => ({ name, ts })),
      steps,
      10,
    );
  it("lets users enter at a later step and continue in order", () => {
    const p = run([
      ["B", 0],
      ["C", 4],
    ]);
    expect(p.covered).toEqual([false, true, true]);
    expect(p.gaps).toEqual([undefined, undefined, 4]);
    expect(p.entry?.name).toBe("B");
  });
  it("reports gaps from the earliest entry that covers the transition", () => {
    const p = run([
      ["A", 0],
      ["B", 2],
      ["C", 20],
      ["B", 21],
      ["C", 25],
    ]);
    expect(p.covered).toEqual([true, true, true]);
    expect(p.gaps).toEqual([undefined, 2, 4]);
    expect(p.entry?.name).toBe("A");
  });
  it("ignores users who matched nothing", () => expect(run([["Z", 0]]).entry).toBeUndefined());
});

describe("funnels and paths over HTTP", () => {
  let db: DB;
  let app: ReturnType<typeof createApp>;
  let appId: string;
  let otherId: string;
  let n = 0;
  const base = nowMillis() - 6 * H;
  const call = async (path: string, body: unknown) => {
    const res = await app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const insert = (
    target: string,
    e: { user: string; name: string; at: number; session?: string; kind?: string; platform?: string; props?: object | undefined },
  ) =>
    db
      .prepare(
        `INSERT INTO events (id, app_id, kind, name, ts, received_at, session_id, user_key, platform, app_version, props)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        `e${n++}`,
        target,
        e.kind ?? "track",
        e.name,
        base + e.at,
        base + e.at,
        e.session ?? `s_${e.user}`,
        e.user,
        e.platform ?? "ios",
        "1.0.0",
        e.props ? JSON.stringify(e.props) : null,
      );
  const createAppNamed = async (name: string) =>
    (
      (await (
        await app.request("/api/apps", {
          method: "POST",
          headers: { authorization: `Bearer ${ADMIN}` },
          body: JSON.stringify({ name }),
        })
      ).json()) as { id: string }
    ).id;

  beforeEach(async () => {
    db = openDb(":memory:");
    app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com" });
    appId = await createAppNamed("Explore");
    otherId = await createAppNamed("Other");
  });

  describe("funnels", () => {
    beforeEach(() => {
      // u1 completes on iOS with the pro plan; u2 stops at B on Android; u3 enters at B and finishes; u4 picks basic.
      insert(appId, { user: "u1", name: "A", at: 0 });
      insert(appId, { user: "u1", name: "B", at: 0.1 * H, props: { plan: "pro" } });
      insert(appId, { user: "u1", name: "C", at: 0.2 * H });
      insert(appId, { user: "u2", name: "A", at: 0, platform: "android" });
      insert(appId, { user: "u2", name: "B", at: 0.5 * H, platform: "android", props: { plan: "pro" } });
      insert(appId, { user: "u3", name: "B", at: 0, props: { plan: "pro" } });
      insert(appId, { user: "u3", name: "C", at: 0.3 * H });
      insert(appId, { user: "u4", name: "A", at: 0 });
      insert(appId, { user: "u4", name: "B", at: 0.1 * H, props: { plan: "basic" } });
      // Another app's events never leak into this one.
      insert(otherId, { user: "u9", name: "A", at: 0 });
      insert(otherId, { user: "u9", name: "B", at: 1 });
    });

    it("keeps the original closed funnel response", async () => {
      const { status, body } = await call(`/api/apps/${appId}/funnel`, { steps: ["A", "B", "C"], days: 2 });
      expect(status).toBe(200);
      expect(body).toEqual([
        { name: "A", users: 3, conversion: 1, stepConversion: 1, medianSecFromPrev: null },
        { name: "B", users: 3, conversion: 1, stepConversion: 1, medianSecFromPrev: 360 },
        { name: "C", users: 1, conversion: 0.3333, stepConversion: 0.3333, medianSecFromPrev: 360 },
      ]);
    });

    it("lets users enter anywhere in an open funnel", async () => {
      const { body } = await call(`/api/apps/${appId}/funnel`, { steps: ["A", "B", "C"], days: 2, mode: "open" });
      expect(body.map((s: any) => s.users)).toEqual([3, 4, 2]);
      // Four users entered the funnel at some step.
      expect(body.map((s: any) => s.conversion)).toEqual([0.75, 1, 0.5]);
      expect(body[0].stepConversion).toBeNull();
      // B → C: u1 and u3 continued out of the four users at B.
      expect(body[2].stepConversion).toBe(0.5);
    });

    it("filters steps on event properties", async () => {
      const { body } = await call(`/api/apps/${appId}/funnel`, {
        steps: ["A", { event: "B", where: [{ property: "plan", op: "eq", value: "pro" }] }, "C"],
        days: 2,
      });
      expect(body.map((s: any) => s.users)).toEqual([3, 2, 1]);
      expect(body[1].name).toBe("B");
    });

    it("breaks a funnel down by the entry platform", async () => {
      const { status, body } = await call(`/api/apps/${appId}/funnel/breakdown`, { steps: ["A", "B"], days: 2, by: "platform" });
      expect(status).toBe(200);
      expect(body.by).toBe("platform");
      expect(body.omitted).toBe(0);
      expect(body.segments.map((s: any) => [s.value, s.users, s.steps[1].users])).toEqual([
        ["ios", 2, 2],
        ["android", 1, 1],
      ]);
    });

    it("rejects invalid definitions with the original and new messages", async () => {
      expect((await call(`/api/apps/${appId}/funnel`, { steps: ["A"] })).body.error).toBe("Choose between 2 and 10 funnel steps");
      expect((await call(`/api/apps/${appId}/funnel`, { steps: ["A", ""] })).body.error).toBe(
        "Choose between 2 and 10 funnel steps",
      );
      const badFilter = await call(`/api/apps/${appId}/funnel`, {
        steps: ["A", { event: "B", where: [{ property: "", op: "eq" }] }],
      });
      expect(badFilter).toEqual({ status: 400, body: { error: "Invalid funnel definition" } });
      expect((await call(`/api/apps/${appId}/funnel`, { steps: ["A", "B"], mode: "any" })).status).toBe(400);
      expect((await call(`/api/apps/${appId}/funnel/breakdown`, { steps: ["A", "B"], by: "country" })).status).toBe(400);
    });
  });

  describe("paths", () => {
    beforeEach(() => {
      const session = (id: string, names: string[], props?: object) =>
        names.forEach((name, i) =>
          insert(appId, {
            user: id,
            session: id,
            name,
            at: i * 60_000,
            kind: "screen",
            props: name === "Paywall" ? props : undefined,
          }),
        );
      session("s1", ["Home", "Paywall", "Checkout", "Done"], { source: "banner" });
      session("s2", ["Home", "Home", "Paywall", "Close"], { source: "settings" });
      session("s3", ["Settings", "Paywall", "Checkout"], { source: "banner" });
      session("s4", ["Home", "Feed"]);
      insert(otherId, { user: "x", session: "s9", name: "Paywall", at: 0, kind: "screen" });
      insert(otherId, { user: "x", session: "s9", name: "Leak", at: 1, kind: "screen" });
    });
    const named = (nodes: PathNode[], depth: number) =>
      nodes.filter((x) => x.depth === depth).map((x) => [x.type === "event" ? x.name : x.type, x.sessions]);

    it("explores forward paths from an anchor", async () => {
      const { status, body } = await call(`/api/apps/${appId}/paths`, { event: "Paywall", depth: 2, days: 2 });
      expect(status).toBe(200);
      expect(body.sessions).toBe(3);
      expect(body.sampled).toBe(false);
      expect(named(body.nodes, 0)).toEqual([["Paywall", 3]]);
      expect(named(body.nodes, 1)).toEqual([
        ["Checkout", 2],
        ["Close", 1],
      ]);
      expect(named(body.nodes, 2)).toEqual([
        ["Done", 1],
        ["end", 1],
        ["end", 1],
      ]);
      expect(JSON.stringify(body)).not.toContain("Leak");
    });

    it("explores backward paths and collapses repeats", async () => {
      const { body } = await call(`/api/apps/${appId}/paths`, { event: "Paywall", direction: "backward", depth: 2, days: 2 });
      expect(named(body.nodes, 1)).toEqual([
        ["Home", 2],
        ["Settings", 1],
      ]);
      // s1 and s2 both started at Home: the repeated Home in s2 is collapsed.
      expect(named(body.nodes, 2)).toEqual([
        ["end", 2],
        ["end", 1],
      ]);
      const raw = await call(`/api/apps/${appId}/paths`, {
        event: "Paywall",
        direction: "backward",
        depth: 2,
        days: 2,
        collapseRepeats: false,
      });
      expect(named(raw.body.nodes, 2)).toEqual([
        ["Home", 1],
        ["end", 1],
        ["end", 1],
      ]);
    });

    it("filters the anchor and merges small branches", async () => {
      const filtered = await call(`/api/apps/${appId}/paths`, {
        event: "Paywall",
        where: [{ property: "source", op: "eq", value: "banner" }],
        depth: 1,
        days: 2,
      });
      expect(filtered.body.sessions).toBe(2);
      expect(named(filtered.body.nodes, 1)).toEqual([["Checkout", 2]]);
      const merged = await call(`/api/apps/${appId}/paths`, { event: "Home", depth: 1, branches: 1, days: 2 });
      expect(named(merged.body.nodes, 1)).toEqual([
        ["Paywall", 2],
        ["other", 1],
      ]);
      expect(merged.body.nodes.find((x: PathNode) => x.type === "other").share).toBe(0.3333);
    });

    it("validates the definition and requires access", async () => {
      expect(await call(`/api/apps/${appId}/paths`, { event: "Paywall", depth: 9 })).toEqual({
        status: 400,
        body: { error: "Invalid path definition" },
      });
      const res = await app.request(`/api/apps/${appId}/paths`, { method: "POST", body: JSON.stringify({ event: "Paywall" }) });
      expect(res.status).toBe(401);
    });
  });
});
