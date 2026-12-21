// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { SystemReport } from "../src/api.ts";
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
