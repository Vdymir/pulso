import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { chiSquarePValue, sampleRatio } from "../src/experiment.ts";
import { DAY, nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;
let now: number;
let n = 0;

const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};
const saved = (path = "", id = appId) => `/api/apps/${id}/experiments/saved${path}`;

const track = (user: string, name: string, ts: number, props?: Record<string, unknown>) =>
  db
    .prepare("INSERT INTO events (id, app_id, kind, name, ts, received_at, user_key, props) VALUES (?,?,?,?,?,?,?,?)")
    .run(`e${n++}`, appId, "track", name, ts, ts, user, props ? JSON.stringify(props) : null);
/** `users` users exposed to `variant` at `ts`, the first `converted` of whom convert an hour later. */
const arm = (variant: string, users: number, converted: number, ts: number, experiment = "paywall") => {
  for (let i = 0; i < users; i++) {
    track(`${experiment}-${variant}-${i}`, "experiment_exposure", ts, { experiment, variant });
    if (i < converted) track(`${experiment}-${variant}-${i}`, "buy", ts + 3_600_000);
  }
};

const definition = (extra: Record<string, unknown> = {}) => ({
  key: "paywall",
  name: "New paywall",
  hypothesis: "A cheaper first month converts more users",
  control: "control",
  variants: [
    { name: "control", weight: 50 },
    { name: "v2", weight: 50 },
  ],
  goal: "buy",
  ...extra,
});
const create = async (extra: Record<string, unknown> = {}) => {
  const res = await api(saved(), { method: "POST", body: definition(extra) });
  expect(res.status).toBe(201);
  return res.body as { id: string };
};
const results = async (id: string) => {
  const res = await api(saved(`/${id}/results`));
  expect(res.status).toBe(200);
  return res.body;
};

beforeEach(async () => {
  now = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com", now: () => now });
  appId = (await api("/api/apps", { method: "POST", body: { name: "Experiments" } })).body.id;
});

describe("sample ratio statistics", () => {
  it("matches chi-square critical values", () => {
    expect(chiSquarePValue(10.828, 1)).toBeCloseTo(0.001, 5);
    expect(chiSquarePValue(3.841, 1)).toBeCloseTo(0.05, 4);
    expect(chiSquarePValue(5.991, 2)).toBeCloseTo(0.05, 4);
    expect(chiSquarePValue(18.307, 10)).toBeCloseTo(0.05, 4);
    expect(chiSquarePValue(0.5, 3)).toBeCloseTo(0.9189, 3);
    expect(chiSquarePValue(0, 1)).toBe(1);
  });

  it("compares exposed users with the expected weights and skips tiny samples", () => {
    const split = [
      { name: "control", weight: 50 },
      { name: "v2", weight: 50 },
    ];
    const srm = sampleRatio(
      [
        { variant: "control", users: 1000 },
        { variant: "v2", users: 800 },
        { variant: "v3", users: 4 },
      ],
      split,
    );
    expect(srm).toMatchObject({ checked: true, users: 1800, degreesOfFreedom: 1, mismatch: true });
    expect(srm.chiSquare).toBeCloseTo(22.22, 2);
    expect(srm.variants[0]).toMatchObject({ variant: "control", users: 1000, expectedUsers: 900, expectedShare: 0.5 });
    expect(srm.unexpected).toEqual([{ variant: "v3", users: 4 }]);
    // 90/10 is what a 90/10 rollout should produce.
    const uneven = sampleRatio(
      [
        { variant: "control", users: 905 },
        { variant: "v2", users: 95 },
      ],
      [
        { name: "control", weight: 90 },
        { name: "v2", weight: 10 },
      ],
    );
    expect(uneven.mismatch).toBe(false);
    expect(sampleRatio([{ variant: "control", users: 3 }], split)).toMatchObject({
      checked: false,
      pValue: null,
      mismatch: false,
    });
  });
});

describe("saved experiments API", () => {
  it("creates, reads, updates, stops and deletes experiments and audits each change", async () => {
    const created = await api(saved(), { method: "POST", body: definition({ windowHours: 48 }) });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      key: "paywall",
      name: "New paywall",
      control: "control",
      goal: "buy",
      windowHours: 48,
      start: null,
      end: null,
      status: "draft",
      startedAt: null,
      stoppedAt: null,
      createdBy: "owner",
    });
    const id = created.body.id;
    expect((await api(saved())).body.experiments.map((e: { id: string }) => e.id)).toEqual([id]);
    expect((await api(saved(`/${id}`))).body.hypothesis).toBe("A cheaper first month converts more users");

    const running = await api(saved(`/${id}`), { method: "PUT", body: definition({ status: "running" }) });
    expect(running.status).toBe(200);
    expect(running.body).toMatchObject({ status: "running", startedAt: now, stoppedAt: null, windowHours: null });
    const started = now;
    now += DAY;
    const stopped = await api(saved(`/${id}`), { method: "PUT", body: definition({ status: "stopped", name: "Paywall v2" }) });
    expect(stopped.body).toMatchObject({ status: "stopped", name: "Paywall v2", startedAt: started, stoppedAt: now });

    expect((await api(saved(`/${id}`), { method: "DELETE" })).status).toBe(204);
    expect((await api(saved(`/${id}`))).status).toBe(404);
    expect((await api(saved(`/${id}/results`))).status).toBe(404);
    expect((await api(saved(`/${id}`), { method: "DELETE" })).status).toBe(404);

    const entries = (await api("/api/audit?limit=200")).body.entries as { action: string; target: string; details: any }[];
    const mine = entries.filter((e) => e.action.startsWith("experiment."));
    expect(mine.map((e) => e.action).sort()).toEqual([
      "experiment.create",
      "experiment.delete",
      "experiment.update",
      "experiment.update",
    ]);
    expect(mine.every((e) => e.target === id)).toBe(true);
    expect(mine.find((e) => e.details?.status === "stopped")?.details).toMatchObject({
      previousStatus: "running",
      key: "paywall",
    });
  });

  it("takes the variants and the control from the flag rollout", async () => {
    const flag = await api(`/api/apps/${appId}/flags/paywall`, {
      method: "PUT",
      body: { type: "string", defaultValue: "classic", rollout: { percentage: 20, value: "v2" } },
    });
    expect(flag.status).toBe(200);
    const res = await api(saved(), { method: "POST", body: { key: "paywall", name: "From flag", goal: "buy" } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      control: "classic",
      variants: [
        { name: "classic", weight: 80 },
        { name: "v2", weight: 20 },
      ],
    });
    const none = await api(saved(), { method: "POST", body: { key: "no_flag", name: "No flag", goal: "buy" } });
    expect(none.status).toBe(400);
    expect(none.body.detail).toContain("no rollout");
  });

  it("validates definitions and refuses duplicate names", async () => {
    const bad = async (extra: Record<string, unknown>) =>
      (await api(saved(), { method: "POST", body: definition(extra) })) as { status: number; body: any };
    expect((await bad({ control: "other" })).body.detail).toBe("control: the control must be one of the variants");
    expect(
      (
        await bad({
          variants: [
            { name: "a", weight: 1 },
            { name: "a", weight: 1 },
          ],
          control: "a",
        })
      ).body.detail,
    ).toBe("variants: variant names must be unique");
    expect((await bad({ start: now, end: now - 1 })).body.detail).toBe("end: the end must be after the start");
    expect((await bad({ key: "bad key" })).status).toBe(400);
    expect((await bad({ variants: [{ name: "a", weight: 0 }] })).status).toBe(400);
    expect((await bad({ status: "paused" })).status).toBe(400);
    await create();
    expect((await bad({ name: "NEW PAYWALL" })).status).toBe(409);
    expect((await api(saved("/missing"), { method: "PUT", body: definition() })).status).toBe(404);
  });

  it("keeps experiments inside their app and removes them with it", async () => {
    const { id } = await create();
    const other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body;
    expect((await api(saved(`/${id}`, other.id))).status).toBe(404);
    expect((await api(saved(`/${id}/results`, other.id))).status).toBe(404);
    expect((await api(saved(`/${id}`, other.id), { method: "PUT", body: definition() })).status).toBe(404);
    expect((await api(saved(`/${id}`, other.id), { method: "DELETE" })).status).toBe(404);
    expect((await api(saved("", other.id))).body).toEqual({ experiments: [] });
    expect((await api(`/api/apps/${appId}`, { method: "DELETE" })).status).toBe(204);
    expect(db.prepare("SELECT COUNT(*) n FROM experiments").get()).toEqual({ n: 0 });
  });

  it("lets read tokens view results but not change experiments, and hides other apps", async () => {
    const { id } = await create();
    const other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body;
    const token = async (scopes: string[], appIds: string[] | null = null) =>
      (await api("/api/access/tokens", { method: "POST", body: { name: shortId(), scopes, appIds } })).body.secret as string;
    const reader = await token(["read"], [appId]);
    expect((await api(saved(), { bearer: reader })).status).toBe(200);
    expect((await api(saved(`/${id}/results`), { bearer: reader })).status).toBe(200);
    expect((await api(saved(), { method: "POST", bearer: reader, body: definition({ name: "x" }) })).status).toBe(403);
    expect((await api(saved(`/${id}`), { method: "PUT", bearer: reader, body: definition() })).status).toBe(403);
    expect((await api(saved(`/${id}`), { method: "DELETE", bearer: reader })).status).toBe(403);
    expect((await api(saved("", other.id), { bearer: reader })).status).toBe(404);
    const writer = await token(["read", "write"], [appId]);
    expect((await api(saved(), { method: "POST", bearer: writer, body: definition({ name: "By token" }) })).status).toBe(201);
  });
});

describe("results and verdict", () => {
  /** A run that started `days` days ago with the given status. */
  const run = async (days: number, extra: Record<string, unknown> = {}) =>
    (await create({ status: "running", start: now - days * DAY, ...extra })).id;

  it("keeps collecting below the minimum users per arm, even with a large difference", async () => {
    const id = await run(10);
    arm("control", 60, 6, now - 9 * DAY);
    arm("v2", 60, 40, now - 9 * DAY);
    const r = await results(id);
    expect(r.verdict).toMatchObject({ state: "collecting", winner: null, variants: {} });
    expect(r.verdict.reasons).toContain("few_users");
    expect(r.arms.find((a: any) => a.variant === "v2").vsControl.significant).toBe(true);
  });

  it("keeps collecting before the minimum duration and before the planned end", async () => {
    const short = await run(3);
    arm("control", 200, 20, now - 2 * DAY);
    arm("v2", 200, 80, now - 2 * DAY);
    const r = await results(short);
    expect(r.verdict.state).toBe("collecting");
    expect(r.verdict.reasons).toEqual(["too_short"]);
    expect(r.run.elapsedDays).toBeCloseTo(3, 6);

    const planned = await create({ name: "Planned", status: "running", start: now - 10 * DAY, end: now + 4 * DAY });
    expect((await results(planned.id)).verdict).toMatchObject({ state: "collecting", reasons: ["before_planned_end"] });

    const draft = await create({ name: "Draft" });
    expect((await results(draft.id)).verdict.reasons).toEqual(expect.arrayContaining(["not_started", "too_short"]));
  });

  it("blocks the verdict on a sample ratio mismatch and shows observed against expected", async () => {
    const id = await run(10);
    arm("control", 1000, 100, now - 9 * DAY);
    arm("v2", 800, 200, now - 9 * DAY);
    const r = await results(id);
    expect(r.verdict).toMatchObject({ state: "srm", winner: null });
    expect(r.verdict.reasons[0]).toBe("srm");
    expect(r.srm).toMatchObject({ checked: true, mismatch: true, threshold: 0.001, users: 1800 });
    expect(r.srm.pValue).toBeLessThan(0.001);
    expect(r.srm.variants.map((v: any) => [v.variant, v.users, v.expectedUsers])).toEqual([
      ["control", 1000, 900],
      ["v2", 800, 900],
    ]);
  });

  it("counts numeric and text variants as one and leaves exposures without a variant out of the split", async () => {
    const id = await run(10, {
      control: "1",
      variants: [
        { name: "1", weight: 50 },
        { name: "2", weight: 50 },
      ],
    });
    const at = now - 9 * DAY;
    for (let i = 0; i < 150; i++) {
      // Half the users of each variant send the flag value as a number, as a direct HTTP client might.
      const value = (variant: number) => (i % 2 ? variant : String(variant));
      track(`one-${i}`, "experiment_exposure", at, { experiment: "paywall", variant: value(1) });
      track(`two-${i}`, "experiment_exposure", at, { experiment: "paywall", variant: value(2) });
      track(`two-${i}`, "experiment_exposure", at + 1000, { experiment: "paywall", variant: value(2) === 2 ? "2" : 2 });
    }
    // Exposures without a usable variant neither place a user nor make a crossover.
    track("missing", "experiment_exposure", at, { experiment: "paywall" });
    track("object", "experiment_exposure", at, { experiment: "paywall", variant: { name: "2" } });
    track("one-0", "experiment_exposure", at + 1000, { experiment: "paywall", variant: null });
    const r = await results(id);
    expect(r.arms.map((a: any) => [a.variant, a.users, a.crossovers])).toEqual([
      ["1", 150, 0],
      ["2", 150, 0],
    ]);
    expect(r.srm).toMatchObject({ checked: true, mismatch: false, users: 300, unexpected: [] });
  });

  it("calls a mature run better, worse or inconclusive from the interval of the difference", async () => {
    const better = await run(10);
    arm("control", 500, 50, now - 9 * DAY);
    arm("v2", 500, 100, now - 9 * DAY);
    const b = await results(better);
    expect(b.srm.mismatch).toBe(false);
    expect(b.verdict).toMatchObject({ state: "better", winner: "v2", variants: { v2: "better" }, reasons: [] });
    expect(b.arms.find((a: any) => a.variant === "v2").vsControl.difference).toBeCloseTo(0.1, 6);

    const worse = await run(10, { key: "onboarding", name: "Onboarding" });
    arm("control", 500, 100, now - 9 * DAY, "onboarding");
    arm("v2", 500, 50, now - 9 * DAY, "onboarding");
    expect((await results(worse)).verdict).toMatchObject({ state: "worse", winner: null, variants: { v2: "worse" } });

    const flat = await run(10, { key: "icon", name: "Icon" });
    arm("control", 500, 100, now - 9 * DAY, "icon");
    arm("v2", 500, 105, now - 9 * DAY, "icon");
    expect((await results(flat)).verdict).toMatchObject({ state: "inconclusive", variants: { v2: "inconclusive" } });
  });

  it("ends the run when the experiment is stopped and notes an early stop", async () => {
    const { id } = await create({ status: "running", start: now - 10 * DAY, end: now + 10 * DAY });
    arm("control", 500, 50, now - 9 * DAY);
    arm("v2", 500, 100, now - 9 * DAY);
    await api(saved(`/${id}`), {
      method: "PUT",
      body: definition({ status: "stopped", start: now - 10 * DAY, end: now + 10 * DAY }),
    });
    // Exposures after the stop do not count.
    now += DAY;
    arm("late", 50, 0, now - 1000);
    const r = await results(id);
    expect(r.run.end).toBe(now - DAY);
    expect(r.srm.unexpected).toEqual([]);
    expect(r.verdict).toMatchObject({ state: "better", reasons: ["stopped_early"] });
  });

  it("leaves the ad-hoc experiments route unchanged", async () => {
    arm("control", 3, 1, now - DAY);
    const res = await api(`/api/apps/${appId}/experiments?key=paywall&goal=buy&days=7`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body[0]).sort()).toEqual(
      ["arpu", "converted", "crossovers", "high", "isControl", "low", "rate", "revenue", "users", "variant", "vsControl"].sort(),
    );
    expect((await api(`/api/apps/${appId}/experiments?key=paywall`)).status).toBe(400);
  });
});
