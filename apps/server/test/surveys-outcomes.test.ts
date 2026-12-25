import { beforeEach, describe, expect, it } from "bun:test";
import { bucket, DAY } from "../src/util.ts";
import {
  api,
  app,
  client,
  complete,
  create,
  db,
  deliver,
  fake,
  key,
  launch,
  nextId,
  reset,
  respond,
  start,
  surveys,
} from "./helpers/surveys.ts";

beforeEach(reset);

describe("delivery", () => {
  it("answers only with a valid key and request, and allows any origin", async () => {
    expect((await client("/v1/surveys", { platform: "ios" }, "pk_wrong")).status).toBe(401);
    const missing = await client("/v1/surveys", { appVersion: "1.0.0" });
    expect(missing.status).toBe(422);
    expect(missing.body.detail).toStartWith("platform:");
    expect((await client("/v1/surveys", { platform: "" })).status).toBe(422);
    const res = await client("/v1/surveys", { platform: "ios" });
    expect(res).toEqual({ status: 200, body: { surveys: [] }, cors: "*" });
    const header = await app.request("/v1/surveys", {
      method: "POST",
      headers: { "x-pulso-key": key },
      body: '{"platform":"web"}',
    });
    expect(header.status).toBe(200);
  });

  it("delivers active surveys in their public shape, never drafts, stopped or deleted ones", async () => {
    const draft = await create({ name: "Draft" });
    const active = await launch({ name: "Active", targeting: { event: "purchase" } });
    const stopped = await launch({ name: "Stopped" });
    const deleted = await launch({ name: "Deleted" });
    await api(surveys(`/${stopped}/stop`), { method: "POST" });
    await api(surveys(`/${deleted}`), { method: "DELETE" });
    const res = await client("/v1/surveys", { platform: "ios", userId: "u1" });
    expect(res.body.surveys).toEqual([
      { id: active, name: "Active", questions: (await api(surveys(`/${active}`))).body.questions, trigger: "purchase" },
    ]);
    expect(Object.keys(res.body.surveys[0]).sort()).toEqual(["id", "name", "questions", "trigger"]);
    expect((await deliver()).includes(draft.id)).toBe(false);
  });

  it("targets platforms without case and a minimum app version", async () => {
    const mobile = await launch({ targeting: { platforms: ["iOS", "android"] } });
    const recent = await launch({ targeting: { minAppVersion: "2.1.0" } });
    const anyone = await launch();
    expect(await deliver({ platform: "IOS", appVersion: "2.1.0" })).toEqual([mobile, recent, anyone]);
    expect(await deliver({ platform: "android", appVersion: "2.10.1" })).toEqual([mobile, recent, anyone]);
    expect(await deliver({ platform: "web", appVersion: "3.0.0" })).toEqual([recent, anyone]);
    expect(await deliver({ platform: "ios", appVersion: "2.0.9" })).toEqual([mobile, anyone]);
    // Without a version, a survey with a minimum version is never offered.
    expect(await deliver({ platform: "ios", appVersion: undefined })).toEqual([mobile, anyone]);
  });

  it("samples a stable share of users by survey", async () => {
    const id = await launch({ targeting: { sample: 30 } });
    const users = Array.from({ length: 400 }, (_, i) => `user-${i}`);
    const picked: string[] = [];
    for (const userId of users) if ((await deliver({ userId })).includes(id)) picked.push(userId);
    // The bucket is the documented hash of `<surveyId>:<userId ?? anonymousId>`.
    expect(picked).toEqual(users.filter((u) => bucket(`${id}:${u}`) < 30));
    expect(picked.length).toBeGreaterThan(80);
    expect(picked.length).toBeLessThan(160);
    // Stable across calls, and the anonymous ID decides when there is no user ID.
    expect((await deliver({ userId: picked[0] })).includes(id)).toBe(true);
    const anon = users.find((u) => bucket(`${id}:${u}`) >= 30) as string;
    expect((await deliver({ anonymousId: anon })).includes(id)).toBe(false);
    expect((await deliver({ anonymousId: picked[1] })).includes(id)).toBe(true);
    expect((await deliver({ userId: anon, anonymousId: picked[1] })).includes(id)).toBe(false);
    // Without any identity only surveys for everyone are offered.
    const everyone = await launch();
    expect(await deliver()).toEqual([everyone]);
  });

  it("stops offering a survey an identity completed or dismissed, but not one it was only shown", async () => {
    const a = await launch({ name: "A" });
    const b = await launch({ name: "B" });
    await respond(a, "shown", { userId: "u1" });
    expect(await deliver({ userId: "u1" })).toEqual([a, b]);
    expect((await complete(a, { stars: 5 }, { userId: "u1" })).status).toBe(200);
    expect(await deliver({ userId: "u1" })).toEqual([b]);
    expect(await deliver({ userId: "u2" })).toEqual([a, b]);

    await respond(b, "dismissed", { anonymousId: "anon-1" });
    expect(await deliver({ anonymousId: "anon-1" })).toEqual([a]);
    expect(await deliver({ anonymousId: "anon-1", userId: "u1" })).toEqual([]);
    expect(await deliver({ anonymousId: "anon-2" })).toEqual([a, b]);
    // Outcomes of a stopped survey still count once it is started again.
    await api(surveys(`/${a}/stop`), { method: "POST" });
    await start(a);
    expect(await deliver({ userId: "u1" })).toEqual([b]);
  });

  it("follows identity links in both directions", async () => {
    const id = await launch();
    const identify = (anonymousId: string, userId: string) =>
      client("/v1/ingest", {
        events: [{ id: `i${nextId()}`, kind: "identify", ts: fake.now, anonymousId, userId }],
      });
    // Linked before the outcome: the anonymous ID resolves to the user.
    await identify("anon-a", "user-a");
    await complete(id, { stars: 4 }, { userId: "user-a" });
    expect(await deliver({ anonymousId: "anon-a" })).toEqual([]);
    // Linked after the outcome: the stored outcome moves to the user, like events.
    await respond(id, "dismissed", { anonymousId: "anon-b" });
    expect(await deliver({ userId: "user-b" })).toEqual([id]);
    await identify("anon-b", "user-b");
    expect(await deliver({ userId: "user-b" })).toEqual([]);
    expect(db.prepare("SELECT user_key FROM survey_responses WHERE anonymous_id = 'anon-b'").get()).toEqual({
      user_key: "user-b",
    });
  });
});

describe("outcomes", () => {
  it("answers 401, 404 and 422 and accepts duplicates once", async () => {
    const id = await launch();
    expect(
      (await client("/v1/surveys/responses", { id: "x", surveyId: id, kind: "shown", ts: fake.now, platform: "ios" }, "pk_no"))
        .status,
    ).toBe(401);
    const invalid = async (body: Record<string, unknown>) => {
      const res = await client("/v1/surveys/responses", {
        id: "x",
        surveyId: id,
        ts: fake.now,
        platform: "ios",
        kind: "shown",
        ...body,
      });
      expect(res.status).toBe(422);
      expect(res.body.error).toBe("Invalid survey response");
      return res.body.detail as string;
    };
    expect(await invalid({ kind: "seen" })).toStartWith("kind:");
    expect(await invalid({ platform: undefined })).toStartWith("platform:");
    expect(await invalid({ ts: -1 })).toStartWith("ts:");
    expect(await invalid({ id: "" })).toStartWith("id:");
    expect(await invalid({ answers: { stars: 3 } })).toStartWith("answers:");
    expect(await invalid({ kind: "completed" })).toStartWith("answers:");
    expect(await invalid({ kind: "completed", answers: { "Bad Id": 1 } })).toStartWith("answers");
    expect(await invalid({ kind: "completed", answers: { why: "x".repeat(2001) } })).toStartWith("answers.why:");
    expect((await client("/v1/surveys/responses", "not json")).status).toBe(422);

    const unknown = await respond("missing", "shown");
    expect(unknown).toMatchObject({ status: 404, body: { error: "unknown survey" } });
    const draft = await create();
    expect((await respond(draft.id, "shown")).status).toBe(404);

    const first = await complete(id, { stars: 2 }, { id: "dup", userId: "u1" });
    expect(first).toEqual({ status: 200, body: { accepted: true }, cors: "*" });
    expect((await complete(id, { stars: 2 }, { id: "dup", userId: "u1" })).body).toEqual({ accepted: true });
    expect((await respond(id, "shown", { id: "dup" })).status).toBe(200);
    expect(db.prepare("SELECT COUNT(*) n FROM survey_responses WHERE id = 'dup'").get()).toEqual({ n: 1 });
  });

  it("accepts late outcomes for stopped surveys but not for deleted ones", async () => {
    const id = await launch();
    await api(surveys(`/${id}/stop`), { method: "POST" });
    expect((await complete(id, { stars: 3 })).status).toBe(200);
    expect((await respond(id, "dismissed")).status).toBe(200);
    await api(surveys(`/${id}`), { method: "DELETE" });
    expect((await complete(id, { stars: 3 })).status).toBe(404);
    expect(db.prepare("SELECT COUNT(*) n FROM survey_responses").get()).toEqual({ n: 0 });
  });

  it("checks answers against the survey's questions", async () => {
    const id = await launch();
    const rejected = async (answers: Record<string, unknown>) => {
      const res = await complete(id, answers);
      expect(res.status).toBe(422);
      expect(res.body.error).toBe("Invalid answers");
      return res.body.detail as string;
    };
    expect(await rejected({})).toBe("stars: this question is required");
    expect(await rejected({ nps: 9 })).toBe("stars: this question is required");
    expect(await rejected({ stars: 5, color: "blue" })).toBe("color: unknown question");
    for (const stars of [0, 6, 2.5, "3"]) expect(await rejected({ stars })).toBe("stars: use a whole number from 1 to 5");
    for (const nps of [-1, 11, 7.5, "9"]) expect(await rejected({ stars: 5, nps })).toBe("nps: use a whole number from 0 to 10");
    for (const plan of ["Enterprise", "free", ["Pro"], 1])
      expect(await rejected({ stars: 5, plan })).toBe("plan: use one of the choices");
    for (const uses of ["Charts", ["Charts", "Maps"]])
      expect(await rejected({ stars: 5, uses })).toBe("uses: use a list of the choices");
    expect(await rejected({ stars: 5, uses: ["Charts", "Charts"] })).toBe("uses: each choice can be picked once");
    expect(await rejected({ stars: 5, why: "   " })).toBe("why: use 1 to 2000 characters after trimming");
    expect(await rejected({ stars: 5, why: 42 })).toBe("why: use text");
    // Values of no answer type at all fail the request schema.
    for (const uses of [[], [1], { a: 1 }])
      expect((await complete(id, { stars: 5, uses })).body.error).toBe("Invalid survey response");

    // Optional questions can be left out, and text is stored trimmed.
    expect(
      (await complete(id, { stars: 1, nps: 0, plan: "Pro", uses: ["Flags", "Charts"], why: "  Faster charts  " }, { id: "full" }))
        .status,
    ).toBe(200);
    expect((await complete(id, { stars: 5 }, { id: "short" })).status).toBe(200);
    const stored = db.prepare("SELECT answers FROM survey_responses WHERE id = 'full'").get() as { answers: string };
    expect(JSON.parse(stored.answers)).toEqual({
      stars: 1,
      nps: 0,
      plan: "Pro",
      uses: ["Flags", "Charts"],
      why: "Faster charts",
    });
  });

  it("stores who answered with the events' user key and clamps device clocks", async () => {
    const id = await launch();
    await respond(id, "shown", {
      id: "a",
      anonymousId: "anon-1",
      sessionId: "s1",
      appVersion: "2.0.0",
      ts: fake.now - 400 * DAY,
    });
    await respond(id, "shown", { id: "b", userId: "u1", anonymousId: "anon-2", ts: fake.now + 10 * DAY });
    expect(
      db
        .prepare(
          "SELECT id, user_key, user_id, anonymous_id, session_id, platform, app_version, ts FROM survey_responses ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        id: "a",
        user_key: "anon:anon-1",
        user_id: null,
        anonymous_id: "anon-1",
        session_id: "s1",
        platform: "ios",
        app_version: "2.0.0",
        ts: fake.now - 30 * DAY,
      },
      {
        id: "b",
        user_key: "u1",
        user_id: "u1",
        anonymous_id: "anon-2",
        session_id: null,
        platform: "ios",
        app_version: null,
        ts: fake.now + 3_600_000,
      },
    ]);
  });
});

describe("results", () => {
  it("counts outcomes and summarizes each question, including NPS", async () => {
    const id = await launch();
    for (let i = 0; i < 10; i++) await respond(id, "shown", { userId: `u${i}` });
    await respond(id, "dismissed", { userId: "u9" });
    const answers = [
      { stars: 5, nps: 10, plan: "Pro", uses: ["Charts", "Alerts"], why: "Love it" },
      { stars: 4, nps: 9, plan: "Pro", uses: ["Charts"] },
      { stars: 4, nps: 8, plan: "Free" },
      { stars: 2, nps: 6, why: "Too slow" },
      { stars: 1, nps: 0, uses: ["Flags", "Charts"] },
    ];
    for (const [i, a] of answers.entries()) {
      fake.now += 1000;
      await complete(id, a, { userId: `u${i}` });
    }
    const res = await api(surveys(`/${id}/results`));
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r).toMatchObject({ shown: 10, dismissed: 1, completed: 5, completionRate: 0.5, computedAt: fake.now });
    expect(r.survey.id).toBe(id);
    const [stars, nps, plan, uses, why] = r.questions;
    expect(stars).toEqual({
      id: "stars",
      type: "rating",
      prompt: "How do you like the app?",
      answered: 5,
      distribution: [
        { value: 1, count: 1 },
        { value: 2, count: 1 },
        { value: 3, count: 0 },
        { value: 4, count: 2 },
        { value: 5, count: 1 },
      ],
      average: 3.2,
    });
    // 2 promoters (9-10), 1 passive (7-8), 2 detractors (0-6): (2 - 2) / 5 = 0.
    expect(nps).toMatchObject({ type: "nps", answered: 5, promoters: 2, passives: 1, detractors: 2, score: 0 });
    expect(nps.distribution).toHaveLength(11);
    expect(nps.distribution.filter((d: { count: number }) => d.count > 0).map((d: { value: number }) => d.value)).toEqual([
      0, 6, 8, 9, 10,
    ]);
    expect(plan).toMatchObject({
      type: "single",
      answered: 3,
      choices: [
        { choice: "Free", count: 1 },
        { choice: "Pro", count: 2 },
      ],
    });
    expect(uses).toMatchObject({
      type: "multiple",
      answered: 3,
      choices: [
        { choice: "Charts", count: 3 },
        { choice: "Alerts", count: 1 },
        { choice: "Flags", count: 1 },
      ],
    });
    expect(why).toMatchObject({ type: "text", answered: 2, answers: { nextCursor: null } });
    expect(why.answers.items.map((x: { text: string }) => x.text)).toEqual(["Too slow", "Love it"]);
    expect(Object.keys(why.answers.items[0]).sort()).toEqual(["appVersion", "id", "platform", "text", "ts"]);

    // More promoters: 3 of 6 promoters, 2 detractors → round(100 / 6) = 17.
    await complete(id, { stars: 5, nps: 9 }, { userId: "u7" });
    const again = (await api(surveys(`/${id}/results`))).body;
    expect(again.questions[1]).toMatchObject({ promoters: 3, passives: 1, detractors: 2, score: 17 });
    expect(again.questions[0].average).toBe(3.5);
    // The list shows the same counts.
    expect((await api(surveys())).body.surveys[0].counts).toEqual({ shown: 10, dismissed: 1, completed: 6 });
  });

  it("reports empty results without dividing by zero", async () => {
    const s = await create();
    const r = (await api(surveys(`/${s.id}/results`))).body;
    expect(r).toMatchObject({ shown: 0, dismissed: 0, completed: 0, completionRate: null });
    expect(r.questions[0]).toMatchObject({ answered: 0, average: null });
    expect(r.questions[1]).toMatchObject({ answered: 0, score: null, promoters: 0 });
  });

  it("pages text answers newest first", async () => {
    const id = await launch();
    for (let i = 0; i < 45; i++) {
      // Two answers share each time, so the cursor must break ties by ID.
      if (i % 2 === 0) fake.now += 1000;
      await complete(id, { stars: 3, ...(i % 3 === 0 ? {} : { why: `answer ${i}` }) }, { id: `t${String(i).padStart(2, "0")}` });
    }
    const expected = Array.from({ length: 45 }, (_, i) => i)
      .filter((i) => i % 3 !== 0)
      .reverse()
      .map((i) => `answer ${i}`);
    const first = (await api(surveys(`/${id}/results`))).body.questions[4].answers;
    expect(first.items).toHaveLength(20);
    const seen: string[] = first.items.map((x: { text: string }) => x.text);
    let cursor = first.nextCursor as string | null;
    while (cursor) {
      const page = await api(surveys(`/${id}/answers/why?limit=7&cursor=${encodeURIComponent(cursor)}`));
      expect(page.status).toBe(200);
      seen.push(...page.body.items.map((x: { text: string }) => x.text));
      cursor = page.body.nextCursor;
    }
    expect(seen).toEqual(expected);
    expect((await api(surveys(`/${id}/answers/why?limit=500`))).body.items).toHaveLength(30);
    expect((await api(surveys(`/${id}/answers/why?cursor=nope`))).status).toBe(400);
    expect((await api(surveys(`/${id}/answers/why?limit=abc`))).status).toBe(400);
    expect((await api(surveys(`/${id}/answers/stars`))).status).toBe(404);
    expect((await api(surveys(`/${id}/answers/nothing`))).status).toBe(404);
  });
});
