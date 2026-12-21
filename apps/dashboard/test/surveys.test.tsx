// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Principal, Survey, SurveyResults, SurveySummary } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { blankDraft, blankQuestion, describeTargeting, draftOf, toInput } from "../src/tabs/Surveys.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  window.location.hash = "";
  // The language test below reloads the modules in Spanish; later files must get English ones again.
  vi.resetModules();
});

const principal = (role: "editor" | "viewer", permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role,
  permissions,
  appIds: null,
});
const editor = principal("editor", ["read", "write"]);
const viewer = principal("viewer", ["read"]);

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};

const survey: Survey = {
  id: "s1",
  name: "Checkout feedback",
  status: "draft",
  questions: [
    { id: "stars", type: "rating", prompt: "How was checkout?", required: true, lowLabel: "Bad" },
    { id: "nps", type: "nps", prompt: "Would you recommend us?", required: false },
    { id: "uses", type: "multiple", prompt: "What do you use?", required: false, choices: ["Charts", "Alerts"] },
    { id: "why", type: "text", prompt: "Anything else?", required: false },
  ],
  targeting: { event: "checkout_completed", platforms: ["ios"], minAppVersion: "2.1.0", sample: 50 },
  createdBy: "self",
  createdAt: 1,
  updatedAt: 1,
  startedAt: null,
  stoppedAt: null,
};

const results = (s: Survey): SurveyResults => ({
  survey: s,
  shown: 40,
  dismissed: 5,
  completed: 20,
  completionRate: 0.5,
  computedAt: Date.now(),
  questions: [
    {
      id: "stars",
      type: "rating",
      prompt: "How was checkout?",
      answered: 20,
      distribution: [1, 2, 3, 4, 5].map((value) => ({ value, count: value === 5 ? 12 : 2 })),
      average: 4.2,
    },
    {
      id: "nps",
      type: "nps",
      prompt: "Would you recommend us?",
      answered: 10,
      distribution: Array.from({ length: 11 }, (_, value) => ({ value, count: value >= 9 ? 3 : 0 })),
      promoters: 6,
      passives: 2,
      detractors: 2,
      score: 40,
    },
    {
      id: "uses",
      type: "multiple",
      prompt: "What do you use?",
      answered: 8,
      choices: [
        { choice: "Charts", count: 6 },
        { choice: "Alerts", count: 3 },
      ],
    },
    {
      id: "why",
      type: "text",
      prompt: "Anything else?",
      answered: 3,
      answers: {
        items: [
          { id: "a1", text: "Faster please", ts: Date.now(), platform: "ios", appVersion: "2.1.0" },
          { id: "a2", text: "Love it", ts: Date.now(), platform: "ios", appVersion: null },
        ],
        nextCursor: "100.a2",
      },
    },
  ],
});

type Call = { method: string; path: string; query: string; body: any };
const serve = (routes: Record<string, (call: Call) => Response>) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const [path, query = ""] = String(url).split("?") as [string, string?];
    const call = {
      method: init.method ?? "GET",
      path,
      query,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    return route ? route(call) : Response.json({ error: "not found" }, { status: 404 });
  });
  return calls;
};

const renderSurveys = (who: Principal, sub: string[] = []) =>
  render(
    <AccessProvider principal={who}>
      <AppView appId="app_1" tab="surveys" sub={sub} />
    </AccessProvider>,
  );

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

it("converts drafts to API input and explains the first problem", () => {
  const draft = blankDraft();
  expect(toInput(draft)).toEqual({ problem: "Give the survey a name." });
  draft.name = " Checkout ";
  expect(toInput(draft)).toEqual({ problem: "Question 1: write the question." });
  draft.questions[0] = { ...draft.questions[0]!, prompt: "How was it?" };
  draft.questions.push({ ...blankQuestion(draft.questions), type: "single", prompt: "Plan?", choices: "Free\n\n Pro \n" });
  draft.questions.push({ ...blankQuestion(draft.questions), id: "q1", type: "text", prompt: "Why?" });
  expect(toInput(draft)).toEqual({ problem: "Question 3: another question already uses this ID." });
  draft.questions[2] = { ...draft.questions[2]!, id: "Why Not" };
  expect(toInput(draft)).toEqual({ problem: "Question 3: use an ID of lowercase letters, digits, _ or -." });
  draft.questions[2] = { ...draft.questions[2]!, id: "why", required: false };
  draft.questions[1] = { ...draft.questions[1]!, choices: "Free" };
  expect(toInput(draft)).toEqual({ problem: "Question 2: list 2 to 10 choices, one per line." });
  draft.questions[1] = { ...draft.questions[1]!, choices: "Free\nFree" };
  expect(toInput(draft)).toEqual({ problem: "Question 2: repeat no choice." });
  draft.questions[1] = { ...draft.questions[1]!, choices: "Free\n\n Pro \n" };
  expect(toInput({ ...draft, sample: "0" })).toEqual({ problem: "The sample must be from 1 to 100%." });
  expect(toInput({ ...draft, minAppVersion: "latest" })).toEqual({ problem: "Use a minimum version such as 2.1.0." });
  expect(toInput({ ...draft, platforms: " iOS, android ,ios ", event: " buy " })).toEqual({
    input: {
      name: "Checkout",
      questions: [
        { id: "q1", type: "rating", prompt: "How was it?", required: true },
        { id: "q2", type: "single", prompt: "Plan?", required: true, choices: ["Free", "Pro"] },
        { id: "why", type: "text", prompt: "Why?", required: false },
      ],
      targeting: { event: "buy", platforms: ["ios", "android"], minAppVersion: null, sample: 100 },
    },
  });
  // A saved survey round-trips through the editor unchanged.
  expect(toInput(draftOf(survey))).toEqual({
    input: { name: survey.name, questions: survey.questions, targeting: survey.targeting },
  });
});

it("describes who sees a survey", () => {
  expect(describeTargeting(survey.targeting)).toBe(
    "Shown after checkout_completed · ios · version 2.1.0 or later · 50% of users",
  );
  expect(describeTargeting({ event: null, platforms: null, minAppVersion: null, sample: 100 })).toBe(
    "Shown any time · all platforms",
  );
});

it("lists surveys with their counts, without create controls for viewers", async () => {
  const summary: SurveySummary = { ...survey, status: "active", counts: { shown: 40, dismissed: 5, completed: 20 } };
  serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/surveys": () => Response.json({ surveys: [summary] }),
  });
  renderSurveys(viewer);
  const link = await screen.findByRole("link", { name: "Checkout feedback" });
  expect(link.getAttribute("href")).toBe("#/apps/app_1/surveys/s1");
  expect(screen.getByText("Active")).toBeTruthy();
  expect(screen.getByText(/40 shown · 20 completed · 5 dismissed/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New survey" })).toBeNull();
  expect(screen.getByRole("link", { name: "Surveys", current: "page" })).toBeTruthy();
});

it("builds and creates a survey with the question builder", async () => {
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "POST /api/apps/app_1/surveys": (call) =>
      Response.json({ ...survey, ...call.body, id: "s2", status: "draft" }, { status: 201 }),
  });
  renderSurveys(editor, ["new"]);
  const form = await screen.findByRole("form", { name: "New survey" });
  fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), { target: { value: "Onboarding" } });
  await click(within(form).getByRole("button", { name: "Create survey" }));
  expect(within(form).getByRole("alert").textContent).toBe("Question 1: write the question.");
  expect(calls.some((c) => c.method === "POST")).toBe(false);

  fireEvent.change(within(form).getByRole("textbox", { name: "Question text" }), { target: { value: "How easy was it?" } });
  await click(within(form).getByRole("button", { name: "Add question" }));
  const second = within(form).getByRole("group", { name: "Question 2" });
  fireEvent.change(within(second).getByRole("combobox", { name: "Type" }), { target: { value: "multiple" } });
  fireEvent.change(within(second).getByRole("textbox", { name: "Question text" }), { target: { value: "Which features?" } });
  fireEvent.change(within(second).getByRole("textbox", { name: "Choices, one per line" }), {
    target: { value: "Charts\nAlerts" },
  });
  await click(within(second).getByRole("checkbox", { name: "Required" }));
  // Reorder: the multiple choice question goes first.
  await click(within(second).getByRole("button", { name: "Move up" }));
  fireEvent.change(within(form).getByRole("textbox", { name: "Platforms (optional)" }), { target: { value: "iOS" } });
  fireEvent.change(within(form).getByRole("spinbutton", { name: "Sample (% of users)" }), { target: { value: "25" } });

  await click(within(form).getByRole("button", { name: "Create survey" }));
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    name: "Onboarding",
    questions: [
      { id: "q2", type: "multiple", prompt: "Which features?", required: false, choices: ["Charts", "Alerts"] },
      { id: "q1", type: "rating", prompt: "How easy was it?", required: true },
    ],
    targeting: { event: null, platforms: ["ios"], minAppVersion: null, sample: 25 },
  });
  expect(window.location.hash).toBe("#/apps/app_1/surveys/s2");
});

it("freezes the questions of a survey that has started", async () => {
  const active = { ...survey, status: "active" as const, startedAt: 1 };
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/surveys/s1": () => Response.json(active),
    "PUT /api/apps/app_1/surveys/s1": (call) => Response.json({ ...active, ...call.body }),
  });
  renderSurveys(editor, ["s1", "edit"]);
  const form = await screen.findByRole("form", { name: "Edit survey" });
  expect(within(form).getByText(/its questions can no longer change/)).toBeTruthy();
  expect((within(form).getByRole("group", { name: "Question 1" }) as HTMLFieldSetElement).disabled).toBe(true);
  expect(within(form).queryByRole("button", { name: "Add question" })).toBeNull();
  fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), { target: { value: "Renamed" } });
  await click(within(form).getByRole("button", { name: "Save survey" }));
  const put = calls.find((c) => c.method === "PUT");
  expect(put?.body.name).toBe("Renamed");
  expect(put?.body.questions).toEqual(survey.questions);
});

it("starts, stops and shows results, then pages text answers", async () => {
  let current: Survey = survey;
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/surveys/s1": () => Response.json(current),
    "GET /api/apps/app_1/surveys/s1/results": () => Response.json(results(current)),
    "POST /api/apps/app_1/surveys/s1/start": () => Response.json((current = { ...current, status: "active", startedAt: 1 })),
    "POST /api/apps/app_1/surveys/s1/stop": () => Response.json((current = { ...current, status: "stopped", stoppedAt: 2 })),
    "GET /api/apps/app_1/surveys/s1/answers/why": () =>
      Response.json({
        items: [{ id: "a3", text: "Older answer", ts: 1, platform: "android", appVersion: "2.0.0" }],
        nextCursor: null,
      }),
  });
  renderSurveys(editor, ["s1"]);
  expect(await screen.findByRole("heading", { name: /Checkout feedback/ })).toBeTruthy();
  expect(screen.getByText("Draft")).toBeTruthy();
  const outcomes = await screen.findByTestId("survey-outcomes");
  expect(within(outcomes).getByText("50.0%")).toBeTruthy();
  expect(screen.getByText("Average 4.20 of 5")).toBeTruthy();
  const nps = screen.getByTestId("question-nps");
  expect(within(nps).getByText("40")).toBeTruthy();
  expect(within(nps).getByText("6 (60.0%)")).toBeTruthy();
  expect(within(screen.getByTestId("question-uses")).getByText("6 (75.0%)")).toBeTruthy();
  expect(screen.getByText("Faster please")).toBeTruthy();

  await click(screen.getByRole("button", { name: "Load more" }));
  expect(screen.getByText("Older answer")).toBeTruthy();
  expect(calls.find((c) => c.path.endsWith("/answers/why"))?.query).toBe("cursor=100.a2");
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

  await click(screen.getByRole("button", { name: "Start" }));
  expect(screen.getByText("Active")).toBeTruthy();
  await click(screen.getByRole("button", { name: "Stop" }));
  expect(screen.getByText("Stopped")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  expect(calls.filter((c) => c.method === "POST").map((c) => c.path.split("/").at(-1))).toEqual(["start", "stop"]);
});

it("deletes a survey after confirmation", async () => {
  const calls = serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/surveys/s1": () => Response.json(survey),
    "GET /api/apps/app_1/surveys/s1/results": () => Response.json(results(survey)),
    "DELETE /api/apps/app_1/surveys/s1": () => new Response(null, { status: 204 }),
  });
  renderSurveys(editor, ["s1"]);
  await click(await screen.findByRole("button", { name: "Delete" }));
  const dialog = screen.getByRole("dialog", { name: 'Delete "Checkout feedback"?' });
  await click(within(dialog).getByRole("button", { name: "Delete survey" }));
  expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  expect(window.location.hash).toBe("#/apps/app_1/surveys");
});

it("keeps viewers out of the editor and hides the controls", async () => {
  serve({
    "GET /api/apps/app_1": () => Response.json(app),
    "GET /api/apps/app_1/surveys/s1": () => Response.json(survey),
    "GET /api/apps/app_1/surveys/s1/results": () => Response.json(results(survey)),
  });
  renderSurveys(viewer, ["s1", "edit"]);
  expect(await screen.findByText("Only people who can edit can create or change surveys.")).toBeTruthy();
  cleanup();
  renderSurveys(viewer, ["s1"]);
  expect(await screen.findByRole("heading", { name: /Checkout feedback/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
});

it.each([
  ["en", "Surveys", "· Rating (1–5) · required", "· NPS (0–10)", "3 (30.0%)", "0 (0.0%)"],
  ["es", "Encuestas", "· Valoración (1–5) · obligatoria", "· NPS (0–10)", "3 (30,0 %)", "0 (0,0 %)"],
] as const)(
  "shows one title, flat question labels and NPS shares without zero bars (%s)",
  async (lang, title, rating, nps, three, zero) => {
    localStorage.setItem("pulso:language", lang);
    vi.resetModules();
    const { AppView: View } = await import("../src/AppView.tsx");
    const { AccessProvider: Access } = await import("../src/session.tsx");
    const summary: SurveySummary = { ...survey, counts: { shown: 0, dismissed: 0, completed: 0 } };
    serve({
      "GET /api/apps/app_1": () => Response.json(app),
      "GET /api/apps/app_1/surveys": () => Response.json({ surveys: [summary] }),
      "GET /api/apps/app_1/surveys/s1": () => Response.json(survey),
      "GET /api/apps/app_1/surveys/s1/results": () => Response.json(results(survey)),
    });
    const view = (sub: string[]) => (
      <Access principal={editor}>
        <View appId="app_1" tab="surveys" sub={sub} />
      </Access>
    );

    const { rerender } = render(view([]));
    await screen.findByRole("link", { name: "Checkout feedback" });
    expect(screen.getAllByRole("heading", { name: title })).toHaveLength(1);

    rerender(view(["s1"]));
    const card = await screen.findByTestId("question-nps");
    const items = screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(items).toContain(`How was checkout? ${rating}`);
    expect(items).toContain(`Would you recommend us? ${nps}`);
    expect(items.some((text) => text.includes("(("))).toBe(false);
    // Values 9 and 10 got 3 answers each out of 10; the other nine values got none and draw no bar.
    expect(within(card).getAllByText(three)).toHaveLength(2);
    expect(within(card).getAllByText(zero)).toHaveLength(9);
    expect(card.querySelectorAll(".bar")).toHaveLength(2);
  },
);
