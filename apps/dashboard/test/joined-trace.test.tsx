// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { DistributedTrace, IssueDetail, JoinedBackendSpan } from "../src/api.ts";
import { forgetReports } from "../src/report-cache.ts";
import { Requests } from "../src/tabs/errors/Requests.tsx";
import { JoinedTrace } from "../src/tabs/JoinedTrace.tsx";
import { reachText } from "../src/tabs/services/impact-text.ts";
import { traceLink } from "../src/tabs/services/backend-text.ts";

const both: DistributedTrace = await Bun.file(
  new URL("../../../protocol/fixtures/valid/distributedTrace.json", import.meta.url),
).json();
const [request] = both.requests;
const [app, backend] = both.spans as [DistributedTrace["spans"][number], JoinedBackendSpan];
let answer: () => Response;
let asked: string[];
beforeEach(() => {
  forgetReports();
  asked = [];
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    return answer();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = async (trace: Partial<DistributedTrace> = {}) => {
  answer = () => Response.json({ ...both, ...trace });
  render(<JoinedTrace appId="a" traceId={both.traceId} onClose={() => {}} />);
  const region = await screen.findByRole("region", { name: "Trace detail" });
  await within(region).findAllByRole("listitem");
  return region;
};
const spansOf = (region: HTMLElement) => [...region.querySelectorAll(".waterfall li")].map((li) => li.textContent);

it("says who failed, labels each side, and goes back to the session", async () => {
  const region = await show();
  const [first] = within(within(region).getByRole("list", { name: "Requests of the app" })).getAllByRole("listitem");
  expect(first!.textContent).toContain("The backend failed");
  expect(first!.textContent).toContain("POST api.example.invalid/orders/:id → 500, 180 ms. Backend 84 ms, everything else 96 ms");
  expect(within(first!).getByRole("link").getAttribute("href")).toBe("#/apps/a/users/user-1/sessions/session-1");
  const spans = spansOf(region);
  expect(spans[0]).toStartWith("App HTTP request");
  expect(spans[1]).toStartWith("Backend POST /orders/:id Error checkout, request");
  expect(spans[1]).toContain("estimated place");
  expect(region.textContent).toContain("cannot be told apart");
  expect(region.textContent).toContain("Other spans of the backends in this trace");
  expect(region.textContent).toContain("A backend began this trace itself");
  expect(region.textContent).not.toMatch(/did not happen/);
});

it("says that nothing was received, and why it may be, never that nothing happened", async () => {
  const reasons = ["context_unknown", "sampled_out", "something_new"];
  const region = await show({
    backend: null,
    unlinked: null,
    spans: [app],
    requests: [{ ...request!, session: null, httpStatus: 0, backend: { state: "not_received", reasons } }],
  });
  expect(region.textContent).toContain("Nothing received from a backend");
  expect(region.textContent).toContain("→ no answer");
  expect(region.textContent).toContain("It does not mean that the backend did nothing.");
  const listed = [...region.querySelectorAll(".trace-reasons li")].map((li) => li.textContent);
  expect(listed[0]).toContain("older version");
  // A reason of a newer server is shown with its own name.
  expect(listed[2]).toBe("something_new");
  expect(within(region).queryByRole("link")).toBeNull();
});

it("shows a trace that only the backend has, and one with two services that share a span id", async () => {
  const alone = await show({ app: null, requests: [], spans: [], unlinked: { ...both.unlinked!, reasons: ["not_recorded"] } });
  expect(alone.textContent).toContain("Nothing received from the app");
  expect(alone.textContent).toContain("without consent for performance");
  cleanup();
  forgetReports();
  const twin = { ...backend, service: "stock", name: "GET /stock", parentSpanId: backend.spanId };
  const child = { ...backend, spanId: "c", service: "stock", name: "SELECT", parentSpanId: backend.spanId };
  const region = await show({ spans: [app, backend, twin, child] });
  const left = [...region.querySelectorAll<HTMLElement>(".waterfall-name")].map((x) => x.style.paddingLeft);
  expect(spansOf(region)).toHaveLength(5);
  expect(left.slice(0, 4)).toEqual(["0px", "16px", "32px", "48px"]);
});

it("explains a trace that expired, and asks again after a failure", async () => {
  answer = () => Response.json({ error: "not found" }, { status: 404 });
  render(<JoinedTrace appId="a" traceId={both.traceId} onClose={() => {}} />);
  expect((await screen.findByRole("alert")).textContent).toContain("It may have expired");
  answer = () => Response.json(both);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("list", { name: "Requests of the app" })).toBeTruthy();
});

it("lists the traces of the session just before an error, and nothing without them", async () => {
  const ts = 1_798_455_600_000;
  const latest = { user_key: "ana", session_id: "s/1", ts } as NonNullable<IssueDetail["latest"]>;
  const item = (n: number, more: object) => ({
    key: `p:${n}`,
    ts: ts - n * 1_000,
    kind: "perf",
    title: "http.request",
    detail: "180 ms",
    ref: null,
    ...more,
  });
  answer = () => Response.json({ items: [item(9, {}), item(3, { traceId: both.traceId }), item(-60, { traceId: "later" })] });
  const { container } = render(<Requests appId="a" latest={latest} />);
  const link = await screen.findByRole("link");
  expect(link.getAttribute("href")).toBe(traceLink("a", both.traceId));
  expect(screen.getAllByRole("row")).toHaveLength(2);
  expect(container.textContent).toContain("It does not say that they caused it");
  expect(asked).toEqual([`/api/apps/a/users/ana/sessions/s%2F1?limit=1000&afterTs=${ts - 300_000}&afterKey=0`]);
  cleanup();
  render(<Requests appId="a" latest={{ ...latest, session_id: null }} />);
  expect(asked).toHaveLength(1);
});

it("says what share of the failed requests of an incident is known", () => {
  const reach = { failed: 120, reached: 70, notReceived: 20, noContext: 10, unknown: 20, notChecked: 0 };
  expect(reachText(reach)).toBe(
    "Of 120, 70 reached a backend; 20 carried the trace and no span was received, which does not prove that they did not arrive; 30 did not carry it, or the SDK does not say",
  );
});
