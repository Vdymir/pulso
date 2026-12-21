// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { AppView } from "../src/AppView.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const app = { id: "demo", name: "Demo App", publicKey: "pk_demo", revenueCat: {} };

/** Renders one section with canned API answers and records what gets downloaded. */
const show = (tab: string, answers: Record<string, unknown>) => {
  const files: { name: string; blob: Blob }[] = [];
  let blob: Blob | undefined;
  vi.spyOn(URL, "createObjectURL").mockImplementation((value) => {
    blob = value as Blob;
    return "blob:test";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    files.push({ name: this.download, blob: blob as Blob });
  });
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(String(url), "http://localhost").pathname;
    return Response.json(path === "/api/apps/demo" ? app : (answers[path.replace("/api/apps/demo/", "")] ?? []));
  });
  render(<AppView appId="demo" tab={tab} sub={[]} />);
  return files;
};

const download = async (files: { name: string; blob: Blob }[], title: string) => {
  const button = await screen.findByRole("button", { name: `Download CSV: ${title}` });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  const file = files.at(-1) as { name: string; blob: Blob };
  // Decoding drops the byte order mark, so it is checked on the bytes.
  expect([...new Uint8Array(await file.blob.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  return { name: file.name, text: (await file.blob.text()).replace(/^\uFEFF/, "") };
};

it("downloads a chart's series with the days it covers in the file name, without opening the table", async () => {
  const day = (d: string, users: number) => ({
    day: d,
    users,
    newUsers: 1,
    sessions: 2000,
    crashed: 0,
    errors: 0,
    revenue: -4.5,
  });
  const files = show("overview", {
    overview: {
      kpis: {},
      daily: [day("2026-12-20", 1500), day("2026-12-21", 3)],
      topEvents: [{ name: "=cmd", count: 12000, users: 3, last_seen: 0 }],
      topScreens: [],
      platforms: [{ value: "ios", users: 2, sessions: 4, crash_free: null }],
      versions: [],
    },
  });

  expect(await download(files, "Active users")).toEqual({
    name: "pulso-Demo-App-active-users-2026-12-20-2026-12-21.csv",
    text: "Day,Users,New,Sessions\r\n2026-12-20,1500,1,2000\r\n2026-12-21,3,1,2000\r\n",
  });
  expect((await download(files, "Revenue")).text).toBe("Day,Revenue (USD)\r\n2026-12-20,-4.5\r\n2026-12-21,-4.5\r\n");
  expect((await download(files, "Top events")).text).toBe("Event,Count,Users\r\n'=cmd,12000,3\r\n");
  expect((await download(files, "Platforms")).text).toBe(
    "Platform,Users,Sessions,Crash-free sessions (ratio 0–1)\r\nios,2,4,\r\n",
  );
  // Nothing to download, nothing to press.
  expect(screen.queryByRole("button", { name: "Download CSV: Versions" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Download CSV: Most viewed screens" })).toBeNull();
});

it("downloads retention as ratios, with empty cells for weeks that have no value", async () => {
  const files = show("retention", {
    retention: [
      { week: "2026-12-07", size: 40, retention: [1, 0.25] },
      { week: "2026-12-14", size: 0, retention: [null] },
    ],
  });
  const file = await download(files, "Weekly cohort retention");
  expect(file.name).toBe(`pulso-Demo-App-retention-${new Date().toISOString().slice(0, 10)}.csv`);
  expect(file.text).toBe("Cohort,Users,W0 (ratio 0–1),W1 (ratio 0–1)\r\n2026-12-07,40,1,0.25\r\n2026-12-14,0,,\r\n");
});

it("downloads performance tables with their units and escaped client names", async () => {
  const files = show("performance", {
    performance: {
      metrics: [{ name: '@boot, "cold"', unit: "ms", count: 1200, p50: 1500.5, p75: null, p95: 3000 }],
      http: [{ method: "GET", host: "example.invalid", path: "/a", count: 2, p50: 10, p95: 20, errorRate: 0.5 }],
      trends: {},
    },
    traces: { traces: [] },
  });
  expect((await download(files, "Metrics")).text).toBe(
    'Metric,Samples,p50,p75,p95,Unit\r\n"\'@boot, ""cold""",1200,1500.5,,3000,ms\r\n',
  );
  expect((await download(files, "HTTP requests")).text).toBe(
    "Method,Route,Requests,p50 (ms),p95 (ms),Errors (ratio 0–1)\r\nGET,example.invalid/a,2,10,20,0.5\r\n",
  );
});

it("downloads a saved report's issues without their error messages", async () => {
  const widgets = [{ id: "issues", type: "top_issues", fatalOnly: false, limit: 5 }];
  const report = {
    id: "rep1",
    name: "Weekly",
    description: "",
    visibility: "shared",
    definition: { range: { type: "relative", days: 7 }, filters: { platforms: [], appVersions: [] }, widgets },
    owner: { id: "self", name: null },
    mine: true,
    canEdit: false,
    canDelete: false,
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
  };
  const files: ReturnType<typeof show> = [];
  let blob: Blob | undefined;
  vi.spyOn(URL, "createObjectURL").mockImplementation((value) => {
    blob = value as Blob;
    return "blob:test";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    files.push({ name: this.download, blob: blob as Blob });
  });
  vi.stubGlobal("fetch", async (url: string) => {
    const path = String(url);
    if (path.endsWith("/reports/preview"))
      return Response.json({
        range: { from: Date.UTC(2026, 11, 15), to: Date.UTC(2026, 11, 21, 12), days: 7 },
        truncated: false,
        widgets: [
          {
            id: "issues",
            type: "top_issues",
            rows: [{ id: "i1", type: "TypeError", message: "no user ana@example.invalid", count: 4, fatal: 1, users: 2 }],
          },
        ],
      });
    if (path.endsWith("/reports/rep1")) return Response.json(report);
    if (path.endsWith("/reports/options")) return Response.json({ platforms: [], appVersions: [], events: [] });
    return Response.json(app);
  });
  render(<AppView appId="demo" tab="reports" sub={["rep1"]} />);

  expect(await download(files, "Top issues")).toEqual({
    name: "pulso-Demo-App-Weekly-Top-issues-2026-12-15-2026-12-21.csv",
    text: "Issue ID,Type,Events,Fatal,Users\r\ni1,TypeError,4,1,2\r\n",
  });
});
