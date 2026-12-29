// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { AppInfo, IncidentImpact, Permission, Principal, ServiceTelemetry } from "../src/api.ts";
import { describeEntry } from "../src/security/describe-entry.ts";
import { AccessProvider } from "../src/session.tsx";
import { ServiceIncidents } from "../src/tabs/errors/ServiceIncidents.tsx";
import { Impact } from "../src/tabs/services/Impact.tsx";
import { ServicesTab } from "../src/tabs/Services.tsx";

const BASE = "/api/apps/app";
const fixture = (name: string) => Bun.file(new URL(`../../../protocol/fixtures/valid/${name}.json`, import.meta.url)).json();
let sent: { method: string; path: string; body: any }[];
let answers: Record<string, () => Response>;
beforeEach(() => {
  sent = [];
  answers = {};
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const [method, path] = [init.method ?? "GET", String(input)];
    if (method !== "GET") sent.push({ method, path, body: JSON.parse(String(init.body)) });
    return answers[`${method} ${path}`]?.() ?? Response.json({ error: "not found" }, { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const showImpact = (impact: IncidentImpact) => {
  answers[`GET ${BASE}/service-incidents/i/impact`] = () => Response.json(impact);
  render(<Impact appId="app" path={`${BASE}/service-incidents/i`} />);
  return screen.findByRole("region", { name: "Impact on the app" });
};
const hrefs = (within_: HTMLElement) =>
  within(within_)
    .getAllByRole("link")
    .map((a) => a.getAttribute("href"));

it("tells what was seen, what makes it doubtful and where to look", async () => {
  const impact: IncidentImpact = await fixture("incidentImpact");
  const region = await showImpact({
    ...impact,
    evidence: { ...impact.evidence, limits: ["still_arriving", "something_new"] },
    issues: [{ ...impact.issues[0]!, message: "<img src=x onerror=alert(1)>" }],
  });
  const list = async (name: string) => within(await within(region).findByRole("list", { name })).getAllByRole("listitem");
  expect((await list("What was seen")).map((x) => x.textContent)).toEqual([
    "Failed requests to the service",
    "Errors",
    "Fewer people completed a flow",
    "Requests to other places did not rise as much",
  ]);
  expect((await list("What makes it doubtful")).map((x) => x.textContent)).toEqual([
    "A deployment, update or new version came at the same time.",
  ]);
  // A reason of a newer server is shown with its own name.
  expect((await list("What cannot be said")).map((x) => x.textContent)).toEqual([
    "Data from people who were offline may still arrive.",
    "something_new",
  ]);
  expect(within(region).getByText("Seen in its requests")).toBeTruthy();
  const row = within(region).getByText("Failed requests to the service", { selector: "strong" }).closest("tr")!;
  expect(row.textContent).toContain("50.0% of 60");
  expect(row.textContent).toContain("Worse");
  expect(within(region).getByText("TypeError: <img src=x onerror=alert(1)>")).toBeTruthy();
  expect(region.querySelector("img")).toBeNull();
  expect(region.textContent).toContain("Deployment dep_42");
  expect(region.textContent).not.toMatch(/caused by|because of/i);
  expect(hrefs(region)).toEqual([
    "#/apps/app/errors/iss_1",
    "#/apps/app/releases",
    "#/apps/app/services/traces/trace%3Daaaaaaaaaaaaaaaaaaaaaaaaaaaa241c",
    "#/apps/app/performance",
    "#/apps/app/errors",
    "#/apps/app/funnels",
  ]);
});

it("never shows missing data as no impact", async () => {
  const impact: IncidentImpact = await fixture("incidentImpact");
  const region = await showImpact({
    ...impact,
    evidence: { level: "not_measured", supports: [], against: [], limits: ["no_join", "telemetry_stopped"] },
    ...{
      measures: [],
      issues: [],
      traces: [],
      releases: [],
      latency: null,
      segments: { measure: "errors", rows: [], omitted: 0 },
    },
    join: { source: "none", requests: [], sharedWith: [] },
  });
  expect(await within(region).findByText("Not known", { selector: ".level" })).toBeTruthy();
  expect(region.textContent).toContain("It does not mean that nobody was affected.");
  expect(region.textContent).toContain("Nothing arrived from the app when it usually does.");
  expect(within(region).queryByRole("table")).toBeNull();
});

it("asks again only when somebody wants it, and after a failure", async () => {
  let asked = 0;
  const impact = await fixture("incidentImpact");
  answers[`GET ${BASE}/service-incidents/i/impact`] = () =>
    ++asked === 1 ? Response.json({ error: "Busy" }, { status: 503 }) : Response.json(impact);
  render(<Impact appId="app" path={`${BASE}/service-incidents/i`} />);
  expect((await screen.findByRole("alert")).textContent).toContain("Busy");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  fireEvent.click(await screen.findByRole("button", { name: "Work it out again" }));
  await waitFor(() => expect(asked).toBe(3));
});

const showServices = async (permissions: Permission[], telemetry?: Partial<ServiceTelemetry>) => {
  const limits = { services: 50, monitors: 50, minIntervalSeconds: 60, maxTimeoutMs: 30_000 };
  const services = [{ id: "s1", name: "checkout-api", environment: "production", monitors: [] }];
  answers[`GET ${BASE}/services`] = () => Response.json({ monitoring: { enabled: true, limits }, services });
  answers[`GET ${BASE}/service-incidents?limit=10`] = () => Response.json({ open: 0, incidents: [], next: null });
  answers[`GET ${BASE}/maintenance`] = () => Response.json({ windows: [] });
  answers[`GET ${BASE}/services/s1/telemetry`] = () =>
    Response.json({
      service: { id: "s1", name: "checkout-api", environment: "production" },
      ...{ requests: [], flows: [], revision: 2, updatedAt: null, sharedWith: ["search-api"] },
      used: { source: "monitors", requests: [{ host: "api.example.invalid", path: null }] },
      seen: [
        { host: "cdn.example.invalid", requests: 1200 },
        { host: null, requests: 3 },
      ],
      ...telemetry,
    });
  const principal: Principal = { kind: "member", id: "x", name: "X", role: "admin", permissions, appIds: null };
  render(
    <AccessProvider principal={principal}>
      <ServicesTab app={{ id: "app", name: "Shop" } as AppInfo} />
    </AccessProvider>,
  );
  await screen.findByRole("region", { name: "checkout-api, production" });
};

it("links a service to the requests and flows that people choose", async () => {
  await showServices(["read", "write", "manage"]);
  fireEvent.click(screen.getByRole("button", { name: "Link checkout-api to the app" }));
  const form = within(await screen.findByRole("form", { name: "Link checkout-api to the app" }));
  expect(form.getByText(/the hosts of its monitors are used: api\.example\.invalid\./)).toBeTruthy();
  expect(form.getByText(/These requests are also of search-api/)).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Add cdn.example.invalid (1,200 seen)" }));
  fireEvent.click(form.getByRole("button", { name: "Add request" }));
  const second = within(form.getByRole("group", { name: "Request 2" }));
  fireEvent.change(second.getByLabelText(/^Path/), { target: { value: " /api/checkout " } });
  fireEvent.click(form.getByRole("button", { name: "Add flow" }));
  const flow = within(form.getByRole("group", { name: "Flow 1" }));
  fireEvent.change(flow.getByLabelText("They begin with"), { target: { value: "checkout" } });
  fireEvent.change(flow.getByLabelText("They finish with"), { target: { value: "Thanks" } });
  fireEvent.change(flow.getAllByLabelText("It is")[1]!, { target: { value: "screen" } });
  const url = `${BASE}/services/s1/telemetry`;
  answers[`PUT ${url}`] = () => Response.json({ error: "Someone changed that service meanwhile" }, { status: 409 });
  fireEvent.click(form.getByRole("button", { name: "Save link" }));
  expect((await form.findByRole("alert")).textContent).toContain("Someone changed that service meanwhile");
  expect(sent).toEqual([
    {
      method: "PUT",
      path: url,
      body: {
        requests: [
          { host: "cdn.example.invalid", path: null },
          { host: null, path: "/api/checkout" },
        ],
        flows: [{ from: { kind: "track", name: "checkout" }, to: { kind: "screen", name: "Thanks" }, withinMinutes: 60 }],
        revision: 2,
      },
    },
  ]);
  answers[`PUT ${url}`] = () => Response.json({});
  fireEvent.click(form.getByRole("button", { name: "Save link" }));
  await screen.findByText("Saved.");
  expect(screen.queryByRole("form")).toBeNull();
});

it("does not offer to link a service without permission to manage", async () => {
  await showServices(["read", "write"]);
  expect(screen.queryByRole("button", { name: /^Link/ })).toBeNull();
});

it("shows the services that were down when an issue happened, as a coincidence", async () => {
  answers[`GET ${BASE}/issues/iss_1/service-incidents`] = () =>
    Response.json({ days: 30, occurrences: 0, incidents: [], timeShare: 0 });
  const { container, unmount } = render(<ServiceIncidents appId="app" issueId="iss_1" />);
  await waitFor(() => expect(container.innerHTML).toBe(""));
  unmount();
  const found = await fixture("issueServiceIncidents");
  answers[`GET ${BASE}/issues/iss_2/service-incidents`] = () => Response.json({ ...found, occurrences: 48, timeShare: 0.1 });
  render(<ServiceIncidents appId="app" issueId="iss_2" />);
  expect((await screen.findByRole("link", { name: "checkout-api" })).getAttribute("href")).toBe(
    "#/apps/app/services/incidents/inc_1",
  );
  expect(screen.getByText(/took 10.0% of the time, and 24 of the 48 occurrences were in them/)).toBeTruthy();
});

it("tells the change of the link in the activity log", () => {
  const entry = { id: "1", at: 1, appId: "app", actor: null, action: "service.telemetry", target: "s1", client: null };
  expect(describeEntry({ ...entry, details: { name: "checkout-api" } }, () => null)).toBe(
    "Changed what links service “checkout-api” to the app",
  );
});
