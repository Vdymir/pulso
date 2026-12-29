// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { StorageReport, StorageShare, StorageStatus, SystemReport } from "../src/api.ts";
import { SecurityScreen } from "../src/Security.tsx";
import { AccessProvider } from "../src/session.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderSystem = () =>
  render(
    <AccessProvider
      principal={{
        kind: "owner",
        id: "owner",
        name: "Owner",
        email: null,
        role: "owner",
        permissions: ["admin"],
        appIds: null,
      }}
    >
      <SecurityScreen view="system" sub={[]} />
    </AccessProvider>,
  );

const report: SystemReport = {
  checkedAt: Date.UTC(2026, 11, 21, 10, 30),
  version: "9.9.9",
  bunVersion: "1.5.0",
  startedAt: Date.UTC(2026, 11, 20),
  database: {
    sizeBytes: 5 * 1024 ** 2,
    walBytes: 0,
    freeBytes: 4096,
    diskFreeBytes: 10 * 1024 ** 3,
    diskTotalBytes: 100 * 1024 ** 3,
  },
  apps: [{ id: "app_1", name: "Demo", events24h: 12, events7d: 3400 }],
  checks: [
    { id: "disk_space", level: "warn" },
    { id: "wal_size", level: "ok" },
  ],
};

it("shows sizes, events per app and the checks that need attention", async () => {
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls++;
    return Response.json(report);
  });
  renderSystem();
  expect(screen.getByRole("link", { name: "System" }).getAttribute("aria-current")).toBe("page");
  const warning = (await screen.findByRole("heading", { name: /running out of space/ })).closest("article")!;
  expect(within(warning).getByText("Warning")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: /write-ahead log/ })).toBeNull();
  expect(screen.getByText("9.9.9")).toBeTruthy();
  expect(screen.getByText("5.0 MiB")).toBeTruthy();
  expect(screen.getByText("0 B")).toBeTruthy();
  expect(screen.getByText("4.0 KiB")).toBeTruthy();
  expect(screen.getByText("10.0% of 100.0 GiB")).toBeTruthy();
  const row = screen.getByRole("link", { name: "Demo" }).closest("tr")!;
  expect(row.textContent).toBe("Demo123,400");

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  });
  expect(calls).toBe(2);
});

it("shows what could not be read as missing, not as passing", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      ...report,
      database: { sizeBytes: null, walBytes: null, freeBytes: null, diskFreeBytes: null, diskTotalBytes: null },
      apps: [],
      checks: [],
    } satisfies SystemReport),
  );
  renderSystem();
  expect(await screen.findByText("Disk space could not be checked.")).toBeTruthy();
  expect(screen.getAllByText("—")).toHaveLength(4);
  expect(screen.getByText("Could not be read")).toBeTruthy();
  expect(screen.getByText("No apps yet")).toBeTruthy();
});

it("reports a failed request", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "boom" }, { status: 500 }));
  renderSystem();
  expect((await screen.findByRole("alert")).textContent).toContain("boom");
});

const GIB = 1024 ** 3;
const volume = { freeBytes: 10 * GIB, totalBytes: 100 * GIB, reserveBytes: GIB / 4 };
const storage: StorageStatus = {
  database: { usedBytes: 3 * GIB },
  telemetry: { problem: null, moving: null, lostAt: null, sizeBytes: 2 * GIB, walBytes: 0, usedBytes: GIB },
  disk: {
    shared: true,
    database: volume,
    telemetry: volume,
    stages: { apps: "ok", telemetry: "ok" },
    refusing: null,
    lastRefused: null,
  },
  growth: { database: { low: 1024 ** 2, high: 2 * 1024 ** 2 }, telemetry: null },
  daysLeft: { database: { atLeast: 40, atMost: 90 }, telemetry: { atLeast: 40, atMost: 90 } },
  days: [18, 19, 20].map((d, i) => ({ day: Date.UTC(2026, 11, d), databaseBytes: (i + 1) * GIB, telemetryBytes: null })),
  pendingErasures: 0,
};
const system = (over: Partial<StorageStatus> = {}, checks: SystemReport["checks"] = []): SystemReport => ({
  ...report,
  checks,
  storage: { ...storage, ...over },
});
const factOf = (label: string) => screen.getByText(label).nextElementSibling!.textContent.replaceAll("\u00a0", " ");

it("shows how much both files grow, and the days that are left with their uncertainty", async () => {
  vi.stubGlobal("fetch", async () => Response.json(system()));
  renderSystem();
  await screen.findByRole("heading", { name: "Space" });
  expect(screen.getByText("There is room for everything.")).toBeTruthy();
  expect(factOf("Room for")).toBe("40 to 90 days");
  expect(factOf("The database grows")).toBe("1.0 MiB to 2.0 MiB a day");
  expect(factOf("Traces and logs grow")).toBe("Not known yet: it needs 3 days");
  expect(factOf("Free for both files")).toBe("10.0 GiB of 100.0 GiB (10.0%)");
  expect(screen.getAllByText("Always kept free")).toHaveLength(1);
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Show table" })));
  expect(screen.getByText("Dec 20").closest("tr")!.textContent).toContain("3.0\u00a0GiB");
});

it("says what is refused, and what to do about it", async () => {
  const disk = { ...storage.disk, shared: false, stages: { apps: "full", telemetry: "full" } as const };
  vi.stubGlobal("fetch", async () =>
    Response.json(
      system(
        {
          disk: { ...disk, telemetry: null, refusing: { since: Date.UTC(2026, 11, 21, 10), requests: 1234 } },
          daysLeft: { database: { atLeast: 0, atMost: null }, telemetry: null },
          growth: { database: { low: -1, high: 5 }, telemetry: { low: -5, high: 0 } },
          days: [],
        },
        [
          { id: "disk_reserve", level: "risk", data: { apps: "full", telemetry: "full" } },
          { id: "disk_days", level: "risk", data: { days: 1 } },
          { id: "telemetry_file", level: "warn", data: { problem: "corrupt", moving: null, lostAt: null } },
          { id: "erasures_pending", level: "warn", count: 2 },
        ],
      ),
    ),
  );
  renderSystem();
  expect(await screen.findByText(/The apps keep what they could not send/)).toBeTruthy();
  expect(screen.getByText(/requests that have to come again: 1,234/)).toBeTruthy();
  for (const name of [
    "There is no space, so the apps have to wait",
    "The disk may run out of space in 1 day",
    "The file of the traces and logs cannot be used",
    "2 erasures have not finished",
  ])
    expect(screen.getByRole("heading", { name })).toBeTruthy();
  expect(screen.getByText(/It is damaged. Stop Pulso/)).toBeTruthy();
  expect(factOf("Free for traces and logs")).toBe("Could not be read");
  expect(factOf("Room for the database")).toBe("0 days or more");
  expect(factOf("Room for traces and logs")).toBe("It is not growing");
});

it("works out what takes the space only when somebody asks", async () => {
  const asked: string[] = [];
  const share = (kind: string, bytes: number, name: string | null): StorageShare => ({
    kind,
    bytes,
    rows: 7,
    apps: [{ id: name && `id-${name}`, name, bytes, rows: 7 }],
  });
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    if (!path.endsWith("/storage")) return Response.json(system());
    return Response.json({
      computedAt: 0,
      database: [share("events", 2 * GIB, "Demo"), share("newer_kind", 1024, null)],
      telemetry: null,
    } satisfies StorageReport);
  });
  renderSystem();
  const button = await screen.findByRole("button", { name: "Work it out" });
  expect(asked).toEqual(["/api/system"]);
  await act(async () => void fireEvent.click(button));
  expect(asked).toEqual(["/api/system", "/api/system/storage"]);
  const section = within(screen.getByRole("heading", { name: "What takes the space" }).closest("section")!);
  expect(section.getAllByRole("row").map((r) => r.textContent.replaceAll("\u00a0", " "))).toEqual([
    "Kind of dataSpace, aboutRows",
    "Events and screens2.0 GiB7",
    "newer_kind1.0 KiB7",
    "AppSpace, aboutRows",
    "Demo2.0 GiB7",
    "Of no app1.0 KiB7",
  ]);
  expect(section.getByText(/whose file cannot be read now/)).toBeTruthy();
});
