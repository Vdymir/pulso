// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { api } from "../src/api.ts";
import { useApi, useExtra } from "../src/hooks.ts";
import { changesData, forgetReports } from "../src/report-cache.ts";
import { OverviewTab } from "../src/tabs/Overview.tsx";

const EVENTS = "/api/apps/demo/events?days=30";
const FLAGS = "/api/apps/demo/flags";

/** Requests that wait for the test to answer them, oldest first. */
let waiting: { method: string; path: string; answer: (body: unknown, status?: number) => Promise<void> }[] = [];
const next = async (path: string) => {
  await waitFor(() => expect(waiting.some((r) => r.path === path)).toBe(true));
  const [found] = waiting.splice(
    waiting.findIndex((r) => r.path === path),
    1,
  );
  return found!;
};

beforeEach(() => {
  waiting = [];
  vi.stubGlobal(
    "fetch",
    (path: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve) => {
        const answer = (body: unknown, status = 200) => act(async () => resolve(Response.json(body, { status })));
        waiting.push({ method: init.method ?? "GET", path, answer });
      }),
  );
});
afterEach(() => {
  cleanup();
  forgetReports();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const View = ({ path }: { path: string }) => {
  const { data, error, loading } = useApi<string>(path);
  return <p role="status">{`${data ?? "nothing"}${loading ? ", loading" : ""}${error ? `, ${error}` : ""}`}</p>;
};
const isText = (x: unknown): x is string => typeof x === "string";
const ExtraView = ({ path, body }: { path: string; body?: unknown }) => {
  const { data, stale } = useExtra(path, isText, body);
  return <p role="status">{`${data ?? "nothing"}${stale ? ", stale" : ""}`}</p>;
};
const shown = () => screen.getByRole("status").textContent;
const visit = (view: React.ReactNode) => {
  cleanup();
  render(view);
  return shown();
};
/** Opens a page and answers its request, so that it is remembered. */
const see = async (path: string, answer: string) => {
  visit(<View path={path} />);
  await (await next(path)).answer(answer);
  expect(shown()).toBe(answer);
};

describe("coming back to a report", () => {
  it("shows the last answer at once, marked as loading, and then the new one", async () => {
    expect(visit(<View path={EVENTS} />)).toBe("nothing, loading");
    await (await next(EVENTS)).answer("first");
    expect(visit(<View path={EVENTS} />)).toBe("first, loading");
    await (await next(EVENTS)).answer("second");
    expect(shown()).toBe("second");
  });

  it("shows the error when the new answer fails", async () => {
    await see(EVENTS, "first");
    visit(<View path={EVENTS} />);
    await (await next(EVENTS)).answer({ message: "broken" }, 500);
    expect(shown()).toBe("first, broken");
  });

  it("does the same for extra requests, by path and body", async () => {
    const path = "/api/apps/demo/reports/preview";
    visit(<ExtraView path={path} body={{ days: 7 }} />);
    await (await next(path)).answer("week");
    expect(shown()).toBe("week");
    expect(visit(<ExtraView path={path} body={{ days: 30 }} />)).toBe("nothing");
    expect(visit(<ExtraView path={path} body={{ days: 7 }} />)).toBe("week, stale");
  });

  it("forgets an answer after five minutes, counted from the request", async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    visit(<View path={EVENTS} />);
    const request = await next(EVENTS);
    clock.mockReturnValue(start + 60_000);
    await request.answer("first");
    clock.mockReturnValue(start + 5 * 60_000 - 1);
    expect(visit(<View path={EVENTS} />)).toBe("first, loading");
    clock.mockReturnValue(start + 5 * 60_000);
    expect(visit(<View path={EVENTS} />)).toBe("nothing, loading");
  });

  it("keeps the answer to the last request when two cross", async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    visit(<View path={EVENTS} />);
    const older = await next(EVENTS);
    clock.mockReturnValue(start + 1000);
    visit(<View path={EVENTS} />);
    await (await next(EVENTS)).answer("newer");
    await older.answer("older");
    expect(visit(<View path={EVENTS} />)).toBe("newer, loading");
  });

  it("never remembers what people edit or act on", async () => {
    for (const path of [
      FLAGS,
      "/api/apps/demo",
      "/api/apps/demo/alerts?locale=en",
      "/api/apps/demo/feedback?days=30",
      "/api/apps/demo/privacy",
      "/api/apps/demo/issues/i1?days=30",
      "/api/apps/demo/users/ana",
      "/api/access/members",
    ]) {
      await see(path, "first");
      expect(visit(<View path={path} />)).toBe("nothing, loading");
    }
  });
});

describe("after a write", () => {
  const write = () => api(FLAGS, { method: "PUT", body: {} });

  it("starts again, even when the write fails", async () => {
    await see(EVENTS, "first");
    const saving = write().catch(() => {});
    await (await next(FLAGS)).answer({ message: "broken" }, 500);
    await saving;
    expect(visit(<View path={EVENTS} />)).toBe("nothing, loading");
  });

  it("does not keep a report asked before the write and answered after it", async () => {
    visit(<View path={EVENTS} />);
    const report = await next(EVENTS);
    const saving = write();
    await (await next(FLAGS)).answer({});
    await saving;
    await report.answer("old");
    expect(visit(<View path={EVENTS} />)).toBe("nothing, loading");
  });

  it("does not keep a report asked while the write was on its way", async () => {
    const saving = write();
    const change = await next(FLAGS);
    visit(<View path={EVENTS} />);
    const late = await next(EVENTS);
    await see("/api/apps/demo/retention?weeks=8", "during");
    await change.answer({});
    await saving;
    await late.answer("old");
    expect(visit(<View path={EVENTS} />)).toBe("nothing, loading");
    expect(visit(<View path="/api/apps/demo/retention?weeks=8" />)).toBe("nothing, loading");
  });

  it("tells questions sent as a POST from writes", () => {
    for (const question of [
      "funnel",
      "funnel/breakdown",
      "paths",
      "reports/preview",
      "cohorts/preview",
      "release-recommendations",
    ])
      expect(changesData("POST", `/api/apps/demo/${question}`)).toBe(false);
    for (const change of ["reports", "cohorts", "alerts/test", "surveys/s1/start", "external-incidents"])
      expect(changesData("POST", `/api/apps/demo/${change}`)).toBe(true);
    expect(changesData("DELETE", "/api/apps/demo/cohorts/preview")).toBe(true);
    expect(changesData("GET", FLAGS)).toBe(false);
  });
});

describe("across sessions", () => {
  it("forgets everything on sign-out and sign-in", async () => {
    for (const path of ["/api/auth/logout", "/api/auth/login", "/api/auth/accept"]) {
      await see(EVENTS, "theirs");
      const changing = api(path, { method: "POST" });
      await (await next(path)).answer({});
      await changing;
      expect(visit(<View path={EVENTS} />)).toBe("nothing, loading");
      waiting = [];
    }
  });

  it("does not keep a report of the last session that arrives in the next one", async () => {
    visit(<View path={EVENTS} />);
    const report = await next(EVENTS);
    const leaving = api("/api/auth/logout", { method: "POST" });
    await (await next("/api/auth/logout")).answer({});
    await leaving;
    await report.answer("theirs");
    expect(visit(<View path={EVENTS} />)).toBe("nothing, loading");
  });

  it("forgets everything when the session ends or access is taken away", async () => {
    for (const status of [401, 403, 404]) {
      await see(EVENTS, "before");
      const asking = api(FLAGS).catch(() => {});
      await (await next(FLAGS)).answer({ error: "no" }, status);
      await asking;
      expect(visit(<View path={EVENTS} />)).toBe("nothing, loading");
      waiting = [];
    }
  });
});

it("waits for new answers before saying that nothing needs attention", async () => {
  const day = { users: 5, sessions: 5, crashed: 0, newUsers: 0, errors: 0, revenue: 0 };
  const daily = Array.from({ length: 7 }, (_, i) => ({ ...day, day: `2026-01-0${i + 1}` }));
  const overview = { kpis: { mau: 5, sessions: 5 }, daily, topEvents: [], topScreens: [], platforms: [], versions: [] };
  let answers = true;
  vi.stubGlobal("fetch", (path: string) => {
    // The second time only the alerts answer, which are never remembered.
    if (!answers && !path.endsWith("/alerts")) return new Promise(() => {});
    if (path.includes("/overview")) return Promise.resolve(Response.json(overview));
    if (path.includes("/release-health")) return Promise.resolve(Response.json({ platforms: [] }));
    if (path.endsWith("/alerts")) return Promise.resolve(Response.json({ rules: [] }));
    return Promise.resolve(Response.json(path.includes("/reports/preview") ? { widgets: [] } : []));
  });
  const app = { id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {}, modules: ["analytics", "errors"] };
  const page = <OverviewTab app={app as never} days={7} sub={[]} reloadApp={() => {}} />;
  render(page);
  expect(await screen.findByText(/Nothing needs you right now/)).toBeTruthy();
  cleanup();
  answers = false;
  render(page);
  expect(screen.getByRole("group", { name: "Active users" })).toBeTruthy();
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.queryByText(/Nothing needs you right now/)).toBeNull();
});
