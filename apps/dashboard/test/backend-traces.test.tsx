// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type {
  AppInfo,
  BackendCredential,
  BackendOperation,
  BackendTelemetry,
  BackendTrace,
  BackendTraceSummary,
  Permission,
  Principal,
  ServiceIncident,
} from "../src/api.ts";
import { forgetReports } from "../src/report-cache.ts";
import { AccessProvider } from "../src/session.tsx";
import { incidentTraces, questions, readFilters, tracesLink } from "../src/tabs/services/backend-text.ts";
import { ServicesTab } from "../src/tabs/Services.tsx";

const AT = Date.UTC(2026, 11, 28, 11, 0);
const TRACE = "5b8aa5a2d2c872e8321cf37308d69df2";
const telemetry = (over: Partial<BackendTelemetry> = {}): BackendTelemetry => ({
  enabled: true,
  credentials: 1,
  retentionDays: 7,
  limits: {
    spansPerMinute: { server: 600_000, app: 300_000, credential: 150_000 },
    spansPerRequest: 20_000,
    bodyBytes: 8_388_608,
    decompressedBytes: 16_777_216,
    services: 50,
    operationsPerService: 1_000,
  },
  storage: { state: "ok", bytes: 2_000_000, serverBytes: 2_000_000, maxBytes: 2_048_000_000 },
  lastAcceptedAt: AT,
  lastProblemAt: AT,
  week: { requests: 9, accepted: 1_200, repeated: 200, rejected: {}, refused: {} },
  sources: [
    { environment: "production", service: "shop", serviceId: null, spans: 9, operations: 2, firstSeenAt: AT, lastSeenAt: AT },
    { environment: "staging", service: "stock", serviceId: null, spans: 9, operations: 2, firstSeenAt: AT, lastSeenAt: AT },
  ],
  ...over,
});
const operation = (over: Partial<BackendOperation> = {}): BackendOperation => ({
  service: "shop",
  environment: "production",
  operation: "GET /orders/:id",
  kind: "server",
  received: 100,
  errors: 2,
  estimated: null,
  sampling: "unknown",
  p50: 10,
  p95: 20,
  p99: 30,
  ...over,
});
const summary: BackendTraceSummary = {
  traceId: TRACE,
  spanId: "051581bf3cb55c13",
  service: "shop",
  environment: "production",
  operation: "<img src=x onerror=alert(1)>",
  kind: "server",
  startedAt: AT,
  durationMs: 84,
  error: false,
  spans: 2,
  errors: 1,
  services: ["shop", "stock"],
};
const span = { service: "shop", environment: "production", version: null, status: null, attrs: {} } as const;
const trace: BackendTrace = {
  traceId: TRACE,
  startedAt: AT,
  durationMs: 84,
  omittedSpans: 3,
  missingParents: 1,
  spans: [
    { ...span, spanId: "a", parentSpanId: "gone", name: "GET /orders/:id", kind: "server", offsetMs: 0, durationMs: 84 },
    {
      ...span,
      spanId: "b",
      parentSpanId: "a",
      name: "SELECT orders",
      kind: "client",
      offsetMs: 10,
      durationMs: 20,
      status: "error",
      attrs: { "db.system.name": "postgresql", "server.address": "db.internal", "server.port": 5432, "error.type": "Timeout" },
    },
  ],
};
const credential = (over: Partial<BackendCredential> = {}): BackendCredential => ({
  id: "c1",
  name: "Collector",
  environment: "production",
  service: null,
  signals: ["traces"],
  prefix: "otlp_abcdefgh",
  createdAt: AT,
  createdBy: "owner",
  rotatedAt: null,
  lastUsedAt: null,
  previous: null,
  ...over,
});

let state: {
  telemetry: BackendTelemetry;
  operations: BackendOperation[];
  traces: BackendTraceSummary[];
  credentials: BackendCredential[];
};
let asked: string[];
let sent: { method: string; path: string; body: unknown }[];
let fail: string | null;
const answers: [RegExp, () => unknown][] = [
  [/\/backend-telemetry$/, () => state.telemetry],
  [/\/backend-operations\?/, () => ({ from: 0, to: AT, onlyFrom: AT, omittedOperations: 0, operations: state.operations })],
  [/\/backend-traces\?/, () => ({ from: 0, to: AT, onlyFrom: null, traces: state.traces })],
  [/\/backend-traces\/\w+$/, () => trace],
  [/\/backend-credentials$/, () => ({ credentials: state.credentials })],
];
beforeEach(() => {
  forgetReports();
  location.hash = "";
  state = { telemetry: telemetry(), operations: [operation()], traces: [summary], credentials: [credential()] };
  asked = [];
  sent = [];
  fail = null;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (fail && path.includes(fail)) return Response.json({ error: "boom" }, { status: 500 });
    if (method === "GET") {
      asked.push(path);
      return Response.json(answers.find(([pattern]) => pattern.test(path))![1]());
    }
    sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null });
    return method === "DELETE"
      ? new Response(null, { status: 204 })
      : Response.json({ credential: credential(), secret: "otlp_shown-once" });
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
      <ServicesTab app={{ id: "a" } as AppInfo} sub={query ? ["traces", query] : ["traces"]} />
    </AccessProvider>
  );
  const { rerender } = render(view(query));
  await act(async () => {});
  return (next: string) => act(async () => rerender(view(next)));
};
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const sectionOf = (name: string) => within(screen.getByRole("heading", { name }).closest("section")!);

it("keeps the filters in the address, whatever they have", () => {
  const link = tracesLink("a/b", { service: "a & b", operation: "GET /orders/:id", errors: true });
  const parts = link.replace(/^#\//, "").split("/").map(decodeURIComponent);
  expect(parts.slice(0, 4)).toEqual(["apps", "a/b", "services", "traces"]);
  expect(readFilters(parts[4]!)).toMatchObject({ service: "a & b", operation: "GET /orders/:id", errors: true, hours: 24 });
  expect(tracesLink("a")).toBe("#/apps/a/services/traces");
  expect(readFilters("hours=5&from=x&sort=name")).toMatchObject({ hours: 24, from: null, sort: "recent" });

  const incident = { environment: "production", service: "shop", startedAt: AT, endedAt: AT + 60_000 } as ServiceIncident;
  const around = readFilters(decodeURIComponent(incidentTraces("a", incident).split("/").at(-1)!));
  expect(around).toMatchObject({ service: "shop", from: AT - 300_000, to: AT + 360_000 });
  expect(questions(around, 0).traces).toBe(
    `backend-traces?environment=production&service=shop&from=${AT - 300_000}&to=${AT + 360_000}`,
  );
  expect(questions(readFilters("hours=1&errors=1"), AT)).toEqual({
    traces: `backend-traces?errors=1&from=${AT - 3_600_000}`,
    operations: `backend-operations?from=${AT - 3_600_000}`,
  });
});

it("explains how to begin when there is nothing, and asks for no report", async () => {
  state.telemetry = telemetry({ credentials: 0, sources: [], lastAcceptedAt: null });
  state.credentials = [];
  await show();
  expect(screen.getByText(/without a credential nothing is accepted/)).toBeTruthy();
  expect(screen.getByText(/No credentials yet/)).toBeTruthy();
  expect(asked.filter((p) => p.includes("?"))).toEqual([]);
  cleanup();
  await show("", ["read"]);
  expect(screen.queryByRole("heading", { name: "Credentials of backends" })).toBeNull();
  expect(asked.filter((p) => p.endsWith("backend-credentials"))).toHaveLength(1);
});

it("says what each figure is made of", async () => {
  state.operations = [
    operation(),
    operation({ operation: "GET /half", received: 50, estimated: 100, sampling: "sampled" }),
    operation({ operation: "GET /all", received: 1_234, estimated: 1_234, sampling: "none" }),
  ];
  await show();
  const table = sectionOf("Operations of your backends");
  const cells = table
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[1]!.textContent);
  expect(cells).toEqual(["100 arrived", "about 100, from 50", "1,234"]);
  expect(table.getByText(/does not say whether it sends all of them/)).toBeTruthy();
  expect(table.getByText(/too many spans to read them all/)).toBeTruthy();
});

it("changes the address with the filters, and asks for them", async () => {
  const go = await show();
  fireEvent.change(screen.getByLabelText("Environment"), { target: { value: "production" } });
  expect(location.hash).toBe(tracesLink("a", { environment: "production" }));
  await go("environment=production&service=shop");
  expect(
    within(screen.getByLabelText("Service"))
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["All", "shop"]);
  expect(asked.at(-1)).toMatch(/\/backend-traces\?environment=production&service=shop&from=\d+$/);
  // From an operation to its traces, with the keyboard.
  const row = sectionOf("Operations of your backends").getByText("GET /orders/:id").closest("tr")!;
  fireEvent.keyDown(row, { key: "Enter" });
  expect(location.hash).toContain(encodeURIComponent("operation=GET+%2Forders%2F%3Aid"));
  await go("operation=GET+%2Forders%2F%3Aid&from=1000&to=2000");
  expect((screen.getByLabelText("When") as HTMLSelectElement).value).toBe("fixed");
  await press(/Operation: GET \/orders\/:id\. Remove/);
  expect(location.hash).toBe(tracesLink("a", { from: 1000, to: 2000 }));
});

it("shows a trace with its tree, what is missing and texts as they are", async () => {
  await show();
  // What a backend sends is text and never HTML.
  expect(document.querySelector("img")).toBeNull();
  const row = screen.getByText("<img src=x onerror=alert(1)>").closest("tr")!;
  row.focus();
  await act(async () => void fireEvent.click(row));
  expect(document.activeElement?.textContent).toBe("Trace 5b8aa5a2");
  const detail = within(screen.getByRole("region", { name: "Trace detail" }));
  expect(detail.getByText(/3 more spans/)).toBeTruthy();
  expect(detail.getByText(/came without the one that started it/)).toBeTruthy();
  const spans = detail.getAllByRole("listitem").map((li) => li.textContent);
  expect(spans[1]).toContain("SELECT orders Error shop, call, postgresql, db.internal:5432, Timeout");
  await press("Close");
  expect(document.activeElement).toBe(row);
});

it("says why spans are not stored, and what is wrong with the reception", async () => {
  state.telemetry = telemetry({
    storage: { state: "full", bytes: 1, serverBytes: 1, maxBytes: 1 },
    week: { requests: 1, accepted: 5, repeated: 1, rejected: { other_environment: 40, newer: 2 }, refused: { rate_limited: 3 } },
  });
  await show();
  const reception = sectionOf("Reception of traces");
  expect(reception.getByText(/The space for traces is full/)).toBeTruthy();
  expect(reception.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "40 spans of another environment than the credential",
    "3 requests over the limit of spans",
    "2 newer",
  ]);
  cleanup();
  state.telemetry = telemetry({ enabled: false });
  await show();
  expect(screen.getByText(/PULSO_TRACES=off/)).toBeTruthy();
});

it("keeps the rest of the page when a report fails, and asks again", async () => {
  fail = "backend-operations";
  await show();
  const operations = () => sectionOf("Operations of your backends");
  expect(operations().getByRole("alert").textContent).toContain("boom");
  expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
  fail = null;
  await act(async () => void fireEvent.click(operations().getByRole("button", { name: "Retry" })));
  expect(operations().queryByRole("alert")).toBeNull();
});

it("creates, replaces and revokes a credential, and shows its secret once", async () => {
  state.credentials = [credential({ previous: { until: AT, lastUsedAt: null } })];
  await show();
  expect(screen.getByText(/Nobody has used it since/)).toBeTruthy();
  await press("New credential");
  const dialog = within(screen.getByRole("dialog", { name: "New backend credential" }));
  fireEvent.change(dialog.getByLabelText("Name"), { target: { value: " Collector " } });
  await act(async () => void fireEvent.submit(screen.getByRole("dialog").querySelector("form")!));
  expect(screen.getByText('OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20otlp_shown-once"')).toBeTruthy();
  await press("Done");
  expect(document.body.textContent).not.toContain("otlp_shown-once");
  await press("New secret for Collector");
  await press("Replace");
  await press("Done");
  await press("Revoke Collector");
  fail = "backend-credentials/c1";
  await press("Revoke");
  expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toContain("boom");
  fail = null;
  await press("Revoke");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sent).toEqual([
    {
      method: "POST",
      path: "/api/apps/a/backend-credentials",
      body: { name: "Collector", environment: "production", service: null },
    },
    { method: "POST", path: "/api/apps/a/backend-credentials/c1/rotation", body: {} },
    { method: "DELETE", path: "/api/apps/a/backend-credentials/c1", body: null },
  ]);
});
