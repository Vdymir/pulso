import { beforeEach, describe, expect, it } from "bun:test";
import { MAX_SURVEYS, SQL } from "../src/surveys.ts";
import { DAY, shortId } from "../src/util.ts";
import {
  api,
  appId,
  audit,
  client,
  complete,
  create,
  db,
  definition,
  deliver,
  fake,
  launch,
  questions,
  reset,
  respond,
  surveys,
} from "./helpers/surveys.ts";

beforeEach(reset);

describe("survey definitions", () => {
  it("creates, edits, starts, stops and deletes a survey, with an audit entry for each change", async () => {
    const created = await api(surveys(), { method: "POST", body: definition() });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: "Satisfaction",
      status: "draft",
      targeting: { event: null, platforms: null, minAppVersion: null, sample: 100 },
      createdBy: "owner",
      startedAt: null,
      stoppedAt: null,
    });
    // Defaults are filled in: optional questions are not required.
    expect(created.body.questions[1]).toEqual({
      id: "nps",
      type: "nps",
      prompt: "How likely are you to recommend us?",
      required: false,
    });
    const id = created.body.id as string;

    const list = await api(surveys());
    expect(list.body.surveys.map((s: { id: string }) => s.id)).toEqual([id]);
    expect(list.body.surveys[0].counts).toEqual({ shown: 0, dismissed: 0, completed: 0 });
    expect((await api(surveys(`/${id}`))).body.questions).toHaveLength(5);

    // Drafts can change their questions.
    const edited = await api(surveys(`/${id}`), {
      method: "PUT",
      body: definition({
        questions: questions.slice(0, 2),
        targeting: { event: "purchase", platforms: ["iOS", "ios", "Android"] },
      }),
    });
    expect(edited.status).toBe(200);
    expect(edited.body.questions).toHaveLength(2);
    expect(edited.body.targeting).toEqual({ event: "purchase", platforms: ["ios", "android"], minAppVersion: null, sample: 100 });

    const started = await api(surveys(`/${id}/start`), { method: "POST" });
    expect(started.body).toMatchObject({ status: "active", startedAt: fake.now, stoppedAt: null });
    expect((await api(surveys(`/${id}/start`), { method: "POST" })).status).toBe(409);

    // Once started, the questions are frozen but the name and targeting can change.
    const locked = await api(surveys(`/${id}`), { method: "PUT", body: definition() });
    expect(locked.status).toBe(409);
    expect(locked.body.error).toBe("Questions can only change while the survey is a draft");
    const renamed = await api(surveys(`/${id}`), {
      method: "PUT",
      body: { name: "Renamed", questions: edited.body.questions, targeting: { sample: 50 } },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: "Renamed", targeting: { sample: 50, event: null } });

    const firstStart = fake.now;
    fake.now += DAY;
    const stopped = await api(surveys(`/${id}/stop`), { method: "POST" });
    expect(stopped.body).toMatchObject({ status: "stopped", startedAt: firstStart, stoppedAt: fake.now });
    expect((await api(surveys(`/${id}/stop`), { method: "POST" })).status).toBe(409);
    fake.now += DAY;
    const restarted = await api(surveys(`/${id}/start`), { method: "POST" });
    expect(restarted.body).toMatchObject({ status: "active", startedAt: firstStart, stoppedAt: null });

    expect((await api(surveys(`/${id}`), { method: "DELETE" })).status).toBe(204);
    for (const path of ["", "/results", "/answers/why"]) expect((await api(surveys(`/${id}${path}`))).status).toBe(404);
    expect((await api(surveys(`/${id}`), { method: "DELETE" })).status).toBe(404);
    expect((await api(surveys(`/${id}/start`), { method: "POST" })).status).toBe(404);
    expect((await api(surveys(`/${id}`), { method: "PUT", body: definition() })).status).toBe(404);

    const entries = await audit();
    expect(entries.map((e) => e.action)).toEqual([
      "survey.create",
      "survey.update",
      "survey.start",
      "survey.update",
      "survey.stop",
      "survey.start",
      "survey.delete",
    ]);
    expect(entries.every((e) => e.target === id)).toBe(true);
    expect(entries[0]?.details).toEqual({ name: "Satisfaction", status: "draft", questions: 5 });
    expect(entries[4]?.details).toEqual({ name: "Renamed", status: "stopped", questions: 2, previousStatus: "active" });
    // Prompts and choices never reach the audit log.
    expect(JSON.stringify(entries)).not.toContain("recommend");
  });

  it("does not stop a draft and keeps stopping from moving a survey back to draft", async () => {
    const s = await create();
    expect((await api(surveys(`/${s.id}/stop`), { method: "POST" })).status).toBe(409);
    expect((await api(surveys(`/${s.id}`))).body.status).toBe("draft");
  });

  it("validates every question type", async () => {
    const problem = async (body: unknown) => {
      const res = await api(surveys(), { method: "POST", body });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid survey");
      return res.body.detail as string;
    };
    const one = (q: Record<string, unknown>) => definition({ questions: [{ id: "q", prompt: "Why?", ...q }] });

    expect(await problem({ questions })).toStartWith("name:");
    expect(await problem(definition({ name: " " }))).toStartWith("name:");
    expect(await problem(definition({ name: "x".repeat(101) }))).toStartWith("name:");
    expect(await problem(definition({ questions: [] }))).toStartWith("questions:");
    expect(
      await problem(definition({ questions: Array.from({ length: 11 }, (_, i) => ({ ...questions[1], id: `q${i}` })) })),
    ).toStartWith("questions:");
    expect(await problem(one({ type: "essay" }))).toStartWith("questions.0.type:");
    expect(await problem(one({ type: "text", id: "Has Spaces" }))).toBe(
      "questions.0.id: use 1-40 lowercase letters, digits, _ or -",
    );
    expect(await problem(one({ type: "text", id: "x".repeat(41) }))).toStartWith("questions.0.id:");
    expect(await problem(one({ type: "text", prompt: "   " }))).toStartWith("questions.0.prompt:");
    expect(await problem(one({ type: "text", prompt: "x".repeat(301) }))).toStartWith("questions.0.prompt:");
    expect(await problem(definition({ questions: [questions[0], { ...questions[1], id: "stars" }] }))).toBe(
      "questions.1.id: question IDs must be unique",
    );
    // Fields that do not apply to the type are refused, not dropped.
    expect(await problem(one({ type: "rating", choices: ["a", "b"] }))).toContain("choices");
    expect(await problem(one({ type: "text", lowLabel: "low" }))).toContain("lowLabel");
    expect(await problem(one({ type: "single", choices: ["a", "b"], highLabel: "x" }))).toContain("highLabel");
    expect(await problem(one({ type: "rating", lowLabel: "x".repeat(61) }))).toStartWith("questions.0.lowLabel:");
    expect(await problem(one({ type: "nps", required: "yes" }))).toStartWith("questions.0.required:");
    // Choices: 2 to 10 unique, non-empty strings of up to 100 characters.
    expect(await problem(one({ type: "single" }))).toStartWith("questions.0.choices:");
    expect(await problem(one({ type: "single", choices: ["only"] }))).toStartWith("questions.0.choices:");
    expect(await problem(one({ type: "multiple", choices: Array.from({ length: 11 }, (_, i) => `c${i}`) }))).toStartWith(
      "questions.0.choices:",
    );
    expect(await problem(one({ type: "multiple", choices: ["a", "a"] }))).toBe("questions.0.choices: choices must be unique");
    expect(await problem(one({ type: "single", choices: ["a", " "] }))).toStartWith("questions.0.choices.1:");
    expect(await problem(one({ type: "single", choices: ["a", "x".repeat(101)] }))).toStartWith("questions.0.choices.1:");
    // Targeting.
    expect(await problem(definition({ targeting: { sample: 0 } }))).toStartWith("targeting.sample:");
    expect(await problem(definition({ targeting: { sample: 101 } }))).toStartWith("targeting.sample:");
    expect(await problem(definition({ targeting: { sample: 50.5 } }))).toStartWith("targeting.sample:");
    expect(await problem(definition({ targeting: { minAppVersion: "latest" } }))).toBe(
      "targeting.minAppVersion: use a version such as 2.1.0",
    );
    expect(await problem(definition({ targeting: { platforms: [] } }))).toStartWith("targeting.platforms:");
    expect(await problem(definition({ targeting: { event: "" } }))).toStartWith("targeting.event:");
    expect(await problem(definition({ targeting: { audience: "all" } }))).toStartWith("targeting:");

    const ok = await api(surveys(), {
      method: "POST",
      body: definition({ targeting: { event: "checkout_done", platforms: ["web"], minAppVersion: "2.1.0-beta.1", sample: 1 } }),
    });
    expect(ok.status).toBe(201);
  });

  it("limits the number of surveys per app", async () => {
    const insert = db.prepare(
      "INSERT INTO surveys (id, app_id, name, status, questions, targeting, created_at, updated_at) VALUES (?, ?, 'x', 'draft', '[]', '{}', 0, 0)",
    );
    for (let i = 0; i < MAX_SURVEYS; i++) insert.run(`s${i}`, appId);
    const res = await api(surveys(), { method: "POST", body: definition() });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(`An app can have at most ${MAX_SURVEYS} surveys`);
  });

  it("lets read tokens view surveys and results but not change them, and hides other apps", async () => {
    const id = await launch();
    const other = (await api("/api/apps", { method: "POST", body: { name: "Other" } })).body;
    const token = async (scopes: string[], appIds: string[] | null = null) =>
      (await api("/api/access/tokens", { method: "POST", body: { name: shortId(), scopes, appIds } })).body.secret as string;
    const reader = await token(["read"], [appId]);
    for (const path of ["", `/${id}`, `/${id}/results`, `/${id}/answers/why`])
      expect((await api(surveys(path), { bearer: reader })).status).toBe(200);
    expect((await api(surveys(), { method: "POST", bearer: reader, body: definition() })).status).toBe(403);
    expect((await api(surveys(`/${id}`), { method: "PUT", bearer: reader, body: definition() })).status).toBe(403);
    expect((await api(surveys(`/${id}/stop`), { method: "POST", bearer: reader })).status).toBe(403);
    expect((await api(surveys(`/${id}`), { method: "DELETE", bearer: reader })).status).toBe(403);
    expect((await api(surveys("", other.id), { bearer: reader })).status).toBe(404);
    // A survey belongs to its app: another app's routes do not find it.
    expect((await api(surveys(`/${id}`, other.id))).status).toBe(404);
    expect((await api(surveys(`/${id}/stop`, other.id), { method: "POST" })).status).toBe(404);
    expect((await api(surveys(`/${id}`, other.id), { method: "DELETE" })).status).toBe(404);

    const writer = await token(["read", "write"], [appId]);
    expect((await api(surveys(`/${id}/stop`), { method: "POST", bearer: writer })).status).toBe(200);
    const made = await api(surveys(), { method: "POST", bearer: writer, body: definition() });
    expect(made.status).toBe(201);
    const denied = (await api("/api/audit?action=access.denied")).body.entries as { details: any }[];
    expect(denied.some((e) => e.details.route === "/api/apps/:appId/surveys" && e.details.needs === "write")).toBe(true);

    // Deleting the app deletes its surveys and their responses.
    await respond(id, "shown", { userId: "u1" });
    expect((await api(`/api/apps/${appId}`, { method: "DELETE" })).status).toBe(204);
    expect(db.prepare("SELECT COUNT(*) n FROM surveys").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM survey_responses").get()).toEqual({ n: 0 });
  });
});

describe("privacy", () => {
  const seed = async () => {
    const id = await launch();
    await client("/v1/ingest", { events: [{ id: "link", kind: "identify", ts: fake.now, anonymousId: "anon-1", userId: "u1" }] });
    await respond(id, "shown", { id: "mine-1", anonymousId: "anon-1" });
    // An answer from 40 days ago, sent back then.
    const today = fake.now;
    fake.now -= 40 * DAY;
    await complete(id, { stars: 4, why: "Great" }, { id: "mine-2", userId: "u1" });
    fake.now = today;
    await complete(id, { stars: 2 }, { id: "theirs", userId: "u2" });
    return id;
  };

  it("exports and erases a user's survey responses", async () => {
    const id = await seed();
    const exported = (await api(`/api/apps/${appId}/users/u1/export`)).body;
    expect(exported.surveyResponses).toEqual([
      expect.objectContaining({ id: "mine-2", survey_id: id, kind: "completed", answers: { stars: 4, why: "Great" } }),
      expect.objectContaining({ id: "mine-1", survey_id: id, kind: "shown", answers: null }),
    ]);
    const erase = await api(`/api/apps/${appId}/users/u1`, { method: "DELETE", body: { confirm: "u1" } });
    expect(erase.status).toBe(204);
    expect(db.prepare("SELECT id FROM survey_responses").all()).toEqual([{ id: "theirs" }]);
    expect((await api(`/api/apps/${appId}/users/u1/export`)).body.surveyResponses).toEqual([]);
  });

  it("expires survey responses with analytics retention", async () => {
    await seed();
    const res = await api(`/api/apps/${appId}/privacy`, {
      method: "PUT",
      body: {
        scrub: true,
        scrubKeys: [],
        retention: { analyticsDays: 30, errorsDays: null, feedbackDays: null, screenshotDays: null, revenueDays: null },
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.deleted.surveyResponses).toBe(1);
    expect(db.prepare("SELECT id FROM survey_responses ORDER BY id").all()).toEqual([{ id: "mine-1" }, { id: "theirs" }]);
  });
});

describe("scale", () => {
  it("uses an index for every hot query, without planner statistics", () => {
    for (const [name, sql] of Object.entries({ ...SQL, answered: SQL.answered(3) })) {
      const params = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => "x");
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail);
      expect({ name, scans: plan.filter((d) => d.startsWith("SCAN")) }).toEqual({ name, scans: [] });
      expect(plan.some((d) => d.includes("USING") && d.includes("INDEX"))).toBe(true);
    }
  });

  it("stays fast with thousands of responses", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push(await launch({ name: `Survey ${i}`, targeting: { sample: 50 + i } }));
    const insert = db.prepare(
      `INSERT INTO survey_responses (id, app_id, survey_id, kind, answers, ts, received_at, user_key, platform)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ios')`,
    );
    db.exec("BEGIN");
    for (let i = 0; i < 6000; i++) {
      const kind = i % 3 === 0 ? "completed" : i % 3 === 1 ? "shown" : "dismissed";
      const answers = kind === "completed" ? JSON.stringify({ stars: (i % 5) + 1, nps: i % 11, why: `note ${i}` }) : null;
      insert.run(
        `bulk${i}`,
        appId,
        ids[i % ids.length] as string,
        kind,
        answers,
        fake.now - i * 1000,
        fake.now,
        `user-${i % 2000}`,
      );
    }
    db.exec("COMMIT");

    let started = performance.now();
    for (let i = 0; i < 200; i++) await deliver({ userId: `user-${i}`, anonymousId: `anon-${i}` });
    const perDelivery = (performance.now() - started) / 200;
    started = performance.now();
    const r = await api(surveys(`/${ids[0]}/results`));
    const resultsMs = performance.now() - started;
    expect(r.body.completed).toBe(100);
    expect(r.body.shown).toBe(100);
    // Generous bounds for slow CI machines; both are a few milliseconds locally.
    expect(perDelivery).toBeLessThan(25);
    expect(resultsMs).toBeLessThan(500);
  });
});
