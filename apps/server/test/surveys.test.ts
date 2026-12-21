import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app.ts";
import { type DB, openDb } from "../src/db.ts";
import { MAX_SURVEYS, SQL } from "../src/surveys.ts";
import { bucket, DAY, nowMillis, shortId } from "../src/util.ts";

const ADMIN = "adm_test";
let db: DB;
let app: ReturnType<typeof createApp>;
let appId: string;
let key: string;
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
/** A client call with the public key, sent as text/plain like the SDKs. */
const client = async (path: string, body: unknown, publicKey = key) => {
  const res = await app.request(`${path}?key=${publicKey}`, { method: "POST", body: JSON.stringify(body) });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
    cors: res.headers.get("access-control-allow-origin"),
  } as { status: number; body: any; cors: string | null };
};
const surveys = (path = "", id = appId) => `/api/apps/${id}/surveys${path}`;

const questions = [
  { id: "stars", type: "rating", prompt: "How do you like the app?", required: true, lowLabel: "Not at all", highLabel: "A lot" },
  { id: "nps", type: "nps", prompt: "How likely are you to recommend us?" },
  { id: "plan", type: "single", prompt: "Which plan?", choices: ["Free", "Pro"] },
  { id: "uses", type: "multiple", prompt: "What do you use?", choices: ["Charts", "Alerts", "Flags"] },
  { id: "why", type: "text", prompt: "Anything else?" },
];
const definition = (extra: Record<string, unknown> = {}) => ({ name: "Satisfaction", questions, ...extra });
const create = async (extra: Record<string, unknown> = {}) => {
  // Clients get surveys in the order they started: keep the clock moving so that order is the creation order.
  now += 1;
  const res = await api(surveys(), { method: "POST", body: definition(extra) });
  expect(res.status).toBe(201);
  return res.body as { id: string; status: string };
};
const start = async (id: string) => expect((await api(surveys(`/${id}/start`), { method: "POST" })).status).toBe(200);
const launch = async (extra: Record<string, unknown> = {}) => {
  const s = await create(extra);
  await start(s.id);
  return s.id;
};

const deliver = async (who: Record<string, unknown> = {}) => {
  const res = await client("/v1/surveys", { platform: "ios", appVersion: "2.0.0", ...who });
  expect(res.status).toBe(200);
  return (res.body.surveys as { id: string }[]).map((s) => s.id);
};
const respond = (surveyId: string, kind: string, extra: Record<string, unknown> = {}) =>
  client("/v1/surveys/responses", { id: `r${n++}`, surveyId, kind, ts: now, platform: "ios", ...extra });
const complete = (surveyId: string, answers: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  respond(surveyId, "completed", { answers, ...extra });

const audit = async () =>
  (
    (await api("/api/audit?action=survey&limit=200")).body.entries as { action: string; target: string; details: any }[]
  ).reverse();

beforeEach(async () => {
  now = nowMillis();
  db = openDb(":memory:");
  app = createApp(db, { adminToken: ADMIN, publicUrl: "https://pulso.example.com", now: () => now });
  const created = (await api("/api/apps", { method: "POST", body: { name: "Surveys" } })).body;
  appId = created.id;
  key = created.publicKey;
});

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
    expect(started.body).toMatchObject({ status: "active", startedAt: now, stoppedAt: null });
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

    const firstStart = now;
    now += DAY;
    const stopped = await api(surveys(`/${id}/stop`), { method: "POST" });
    expect(stopped.body).toMatchObject({ status: "stopped", startedAt: firstStart, stoppedAt: now });
    expect((await api(surveys(`/${id}/stop`), { method: "POST" })).status).toBe(409);
    now += DAY;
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
        events: [{ id: `i${n++}`, kind: "identify", ts: now, anonymousId, userId }],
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
      (await client("/v1/surveys/responses", { id: "x", surveyId: id, kind: "shown", ts: now, platform: "ios" }, "pk_no")).status,
    ).toBe(401);
    const invalid = async (body: Record<string, unknown>) => {
      const res = await client("/v1/surveys/responses", {
        id: "x",
        surveyId: id,
        ts: now,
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
    await respond(id, "shown", { id: "a", anonymousId: "anon-1", sessionId: "s1", appVersion: "2.0.0", ts: now - 400 * DAY });
    await respond(id, "shown", { id: "b", userId: "u1", anonymousId: "anon-2", ts: now + 10 * DAY });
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
        ts: now - 30 * DAY,
      },
      {
        id: "b",
        user_key: "u1",
        user_id: "u1",
        anonymous_id: "anon-2",
        session_id: null,
        platform: "ios",
        app_version: null,
        ts: now + 3_600_000,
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
      now += 1000;
      await complete(id, a, { userId: `u${i}` });
    }
    const res = await api(surveys(`/${id}/results`));
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r).toMatchObject({ shown: 10, dismissed: 1, completed: 5, completionRate: 0.5, computedAt: now });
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
      if (i % 2 === 0) now += 1000;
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

describe("privacy", () => {
  const seed = async () => {
    const id = await launch();
    await client("/v1/ingest", { events: [{ id: "link", kind: "identify", ts: now, anonymousId: "anon-1", userId: "u1" }] });
    await respond(id, "shown", { id: "mine-1", anonymousId: "anon-1" });
    // An answer from 40 days ago, sent back then.
    const today = now;
    now -= 40 * DAY;
    await complete(id, { stars: 4, why: "Great" }, { id: "mine-2", userId: "u1" });
    now = today;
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
      insert.run(`bulk${i}`, appId, ids[i % ids.length] as string, kind, answers, now - i * 1000, now, `user-${i % 2000}`);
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
