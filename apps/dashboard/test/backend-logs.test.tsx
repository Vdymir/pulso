// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type {
  AppInfo,
  BackendCredential,
  BackendLog,
  BackendLogGroups,
  BackendLogList,
  BackendTelemetry,
  Permission,
  Principal,
  ServiceIncident,
} from "../src/api.ts";
import { forgetReports } from "../src/report-cache.ts";
import { AccessProvider } from "../src/session.tsx";
import { incidentLogs, logQuestions, logsLink, readLogFilters } from "../src/tabs/services/log-text.ts";
import { ServicesTab } from "../src/tabs/Services.tsx";

// The same answers that the schemas of the server are checked with.
const fixture = async <T,>(name: string): Promise<T> =>
  Bun.file(new URL(`../../../protocol/fixtures/valid/${name}.json`, import.meta.url)).json();
const telemetry = await fixture<BackendTelemetry>("backendTelemetry");
const list = await fixture<BackendLogList>("backendLogs");
const groups = await fixture<BackendLogGroups>("backendLogGroups");
const { credentials } = await fixture<{ credentials: BackendCredential[] }>("backendCredentials");
const [log, first] = [list.logs[0]!, credentials[0]!];
const TRACE = log.traceId!;
const HTML = "<img src=x onerror=alert(1)>";

let state: {
  telemetry: BackendTelemetry;
  pages: BackendLogList[];
  credentials: BackendCredential[];
};
let asked: string[];
let sent: { method: string; path: string; body: unknown }[];
let fail: string | null;
beforeEach(() => {
  forgetReports();
  location.hash = "";
  state = { telemetry, pages: [{ ...list, next: null }], credentials: [first] };
  asked = [];
  sent = [];
  fail = null;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (fail && path.includes(fail)) return Response.json({ error: "boom" }, { status: 500 });
    if (method !== "GET") {
      sent.push({ method, path, body: JSON.parse(String(init.body)) });
      return Response.json({ credential: first, secret: "otlp_shown-once" });
    }
    asked.push(path);
    if (path.endsWith("/backend-telemetry")) return Response.json(state.telemetry);
    if (path.endsWith("/backend-credentials")) return Response.json({ credentials: state.credentials });
    if (path.includes("/backend-log-groups?")) return Response.json(groups);
    const cursor = new URL(path, "http://x").searchParams.get("cursor");
    return Response.json(state.pages[cursor === null ? 0 : state.pages.findIndex((p) => p.next === cursor) + 1]);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = async (query = "", permissions: Permission[] = ["read", "write", "manage"]) => {
  const principal: Principal = { kind: "owner", id: "o", name: "O", role: "owner", permissions, appIds: null };
  const view = (query: string) => (
    <AccessProvider principal={principal}>
      <ServicesTab app={{ id: "a" } as AppInfo} sub={query ? ["logs", query] : ["logs"]} />
    </AccessProvider>
  );
  const { rerender } = render(view(query));
  await act(async () => {});
  return (next: string) => act(async () => rerender(view(next)));
};
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const sectionOf = (name: string) => within(screen.getByRole("heading", { name }).closest("section")!);
const some = (n: number, over: Partial<BackendLog> = {}): BackendLog[] =>
  Array.from({ length: n }, (_, i) => ({ ...log, id: `${over.message}-${i}`, ...over }));

it("keeps the search in the address, whatever it has", () => {
  const link = logsLink("a/b", { service: "a & b", text: "100% /x?", level: "error" });
  const parts = link.replace(/^#\//, "").split("/").map(decodeURIComponent);
  expect(parts.slice(0, 4)).toEqual(["apps", "a/b", "services", "logs"]);
  expect(readLogFilters(parts[4]!)).toMatchObject({ service: "a & b", text: "100% /x?", level: "error", hours: 24 });
  expect(readLogFilters("hours=5&level=loud&trace=x&group=x&from=x")).toEqual(readLogFilters(""));

  const incident = { environment: "production", service: "shop", startedAt: 1_000_000, endedAt: null } as ServiceIncident;
  expect(readLogFilters(decodeURIComponent(incidentLogs("a", incident).split("/").at(-1)!))).toMatchObject({
    service: "shop",
    from: 700_000,
    to: null,
  });
  // A trace is looked for in all that is kept, and its messages are not counted.
  expect(logQuestions(readLogFilters(`trace=${TRACE}`), 5)).toEqual({ logs: `backend-logs?trace=${TRACE}`, groups: null });
  expect(logQuestions(readLogFilters("text=a+b&hours=1"), 3_600_005)).toEqual({
    logs: "backend-logs?text=a+b&from=5",
    groups: "backend-log-groups?text=a+b&from=5",
  });
});

it("shows what a log says, as text, with its trace and the ones like it", async () => {
  state.pages = [{ ...list, next: null, logs: [{ ...log, message: HTML, timeSource: "received" }] }];
  await show();
  expect(document.querySelector("img")).toBeNull();
  const logs = sectionOf("Logs");
  expect(logs.getByText(HTML)).toBeTruthy();
  expect(logs.getByText("Error")).toBeTruthy();
  expect(logs.getByText(/When it arrived/)).toBeTruthy();
  expect(logs.getByText(/numbers, IDs and values were not stored/)).toBeTruthy();
  expect(logs.getByRole("link", { name: "Trace of this log", hidden: true }).getAttribute("href")).toContain(TRACE);
  await act(async () => void fireEvent.click(logs.getByRole("button", { name: "Similar logs", hidden: true })));
  expect(location.hash).toBe(logsLink("a", { group: log.group }));
});

it("asks for what somebody writes only when they send it", async () => {
  const go = await show();
  const before = asked.length;
  fireEvent.change(screen.getByRole("searchbox", { name: /Text/ }), { target: { value: " no stock " } });
  expect(asked).toHaveLength(before);
  await act(async () => void fireEvent.submit(screen.getByRole("search")));
  expect(location.hash).toBe(logsLink("a", { text: "no stock" }));
  await go("text=no+stock&level=error");
  expect(asked.slice(before).map((p) => p.replace(/from=\d+/, "from=1"))).toEqual([
    "/api/apps/a/backend-log-groups?level=error&text=no+stock&from=1",
    "/api/apps/a/backend-logs?level=error&text=no+stock&from=1",
  ]);
  const row = sectionOf("Most common messages").getAllByRole("row")[1]!;
  fireEvent.keyDown(row, { key: "Enter" });
  expect(location.hash).toBe(logsLink("a", { text: "no stock", level: "error", group: groups.groups[0]!.group }));
  await go(`trace=${TRACE}`);
  expect(screen.queryByRole("heading", { name: "Most common messages" })).toBeNull();
  await press(/^Trace: .*Remove$/);
  expect(location.hash).toBe(logsLink("a"));
});

it("adds the older logs, says how far it looked, and lets go on when one page fails", async () => {
  state.pages = [
    { ...list, next: "2.2", logs: some(2, { message: "new" }) },
    { ...list, next: "1.1", searchedFrom: log.at, logs: [] },
    { ...list, next: null, logs: some(1, { message: "old" }) },
  ];
  await show();
  const items = () => sectionOf("Logs").getAllByRole("listitem").length;
  expect(items()).toBe(2);
  fail = "cursor=2.2";
  await press("Older logs");
  expect(screen.getByRole("alert").textContent).toContain("could not be loaded");
  fail = null;
  await press("Older logs");
  expect(items()).toBe(2);
  expect(screen.getByText(/too many logs to read them all at once/)).toBeTruthy();
  await press("Go on looking further back");
  expect(items()).toBe(3);
  expect(screen.queryByRole("button", { name: /Older logs|Go on/ })).toBeNull();
});

it("tells the logs that a small disk left out from the requests that come again", async () => {
  const logs = telemetry.logs!;
  state.telemetry = {
    ...telemetry,
    logs: { ...logs, week: { ...logs.week, rejected: { disk_full: 4 }, refused: { disk_full: 2, unavailable: 1 } } },
  };
  await show();
  expect(
    sectionOf("Reception of logs")
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([
    "4 logs under Error, because the disk had little room",
    "2 requests that the disk had no room for, which backends send again",
    "1 requests while the file could not be used, which backends send again",
  ]);
});

it("explains why there are none, and what is left out", async () => {
  state.pages = [{ ...list, next: null, logs: [] }];
  await show();
  expect(screen.getByText(/No logs match these filters/)).toBeTruthy();
  const reception = sectionOf("Reception of logs");
  expect(reception.getByText(/18,000 Info, 12 without a level/)).toBeTruthy();
  expect(reception.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "3 logs older than what is kept",
    "1 requests over the limit of logs",
  ]);
  cleanup();
  const logs = telemetry.logs!;
  for (const [change, text] of [
    [{ credentials: 0, sources: [] }, /no credential may write logs/],
    [{ enabled: false }, /PULSO_LOGS=off/],
    [{ storage: { ...logs.storage, state: "errors_only" } }, /only errors are stored/],
  ] as const) {
    state.telemetry = { ...telemetry, logs: { ...logs, ...change } as typeof logs };
    await show("", ["read"]);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Credentials of backends" })).toBeNull();
    cleanup();
  }
});

it("lets a credential write logs only when somebody chooses it, and explains what stays", async () => {
  state.credentials = [{ ...first, name: "Collector", signals: ["traces"] }];
  await show();
  await press("Change what Collector writes");
  const dialog = within(screen.getByRole("dialog"));
  const box = dialog.getByRole<HTMLInputElement>("checkbox", { name: "Logs" });
  expect(box.checked).toBe(false);
  expect(dialog.queryByLabelText("What stays of the text")).toBeNull();
  fireEvent.click(box);
  expect(dialog.getByText(/A name inside a sentence may stay/)).toBeTruthy();
  fireEvent.change(dialog.getByRole("combobox", { name: "What stays of the text" }), { target: { value: "message" } });
  expect(dialog.getByText(/messages may have personal data/)).toBeTruthy();
  await press("Save");
  expect(screen.queryByRole("dialog")).toBeNull();

  await press("New credential");
  const form = within(screen.getByRole("dialog"));
  fireEvent.change(form.getByLabelText("Name"), { target: { value: "Logs" } });
  fireEvent.click(form.getByRole("checkbox", { name: "Logs" }));
  fireEvent.click(form.getByRole("checkbox", { name: "Traces" }));
  await press("Create");
  expect(sent).toEqual([
    {
      method: "PATCH",
      path: `/api/apps/a/backend-credentials/${first.id}`,
      body: { signals: ["traces", "logs"], logs: { minLevel: "warn", text: "message" } },
    },
    {
      method: "POST",
      path: "/api/apps/a/backend-credentials",
      body: {
        name: "Logs",
        environment: "production",
        service: null,
        signals: ["logs"],
        logs: { minLevel: "warn", text: "template" },
      },
    },
  ]);
});
