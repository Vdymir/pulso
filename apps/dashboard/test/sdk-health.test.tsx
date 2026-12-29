// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { AppRow } from "../src/api.ts";
import { byNeed, HealthTab, type Sdk, sdkAdvice } from "../src/tabs/Health.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sdk = (name: string, next: Partial<Sdk> = {}): Sdk => ({
  name,
  version: "1.0.0",
  platform: "ios",
  language: "swift",
  accepted: 100,
  rejected: 0,
  dropped_props: 0,
  last_seen: 1,
  latency: 4,
  compatibility: "v1",
  update: false,
  ...next,
});

it("puts SDKs with problems first, then those with an update", () => {
  const sdks = [
    sdk("old"),
    sdk("recent", { last_seen: 9 }),
    sdk("update", { update: true, latest: "1.2.0" }),
    sdk("rejects", { rejected: 3 }),
  ];
  expect(byNeed(sdks).map((s) => s.name)).toEqual(["rejects", "update", "recent", "old"]);
});

it("gives every reason that applies and nothing for a healthy SDK", () => {
  expect(sdkAdvice(sdk("a"))).toEqual([]);
  const all = sdkAdvice(sdk("a", { rejected: 1, dropped_props: 1200, compatibility: "unknown", update: true, latest: "1.2.0" }));
  expect(all.map((a) => a.text)).toEqual([
    "Check event names, timestamps and payload limits.",
    "Properties dropped from reserved events · 1,200",
    "Check SDK metadata",
    "Update to 1.2.0, available in this server release.",
  ]);
  expect(all.map((a) => a.problem)).toEqual([true, true, true, false]);
});

it("shows one row per SDK with its figures", async () => {
  vi.stubGlobal("fetch", async () => Response.json([sdk("pulso-js"), sdk("pulso-swift", { rejected: 3 })]));
  render(<HealthTab app={{ id: "app_1" } as AppRow} days={30} sub={[]} reloadApp={() => {}} />);
  await screen.findByText("pulso-swift 1.0.0");
  expect(screen.getByText("1 needs a look")).toBeTruthy();
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(2);
  expect(within(rows[0]!).getByText("3")).toBeTruthy();
  expect(within(rows[1]!).getByText("Nothing")).toBeTruthy();
});

it("names what is over the limit of listed combinations, and does not ask to fix it", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json([sdk("others", { version: "—", platform: "—", language: "—", compatibility: "unknown" })]),
  );
  render(<HealthTab app={{ id: "app_1" } as AppRow} days={30} sub={[]} reloadApp={() => {}} />);
  const row = (await screen.findByText("Other combinations")).closest("tr")!;
  expect(within(row).getByText("Over the 200 that are listed for an app")).toBeTruthy();
  expect(within(row).getByText("Nothing")).toBeTruthy();
});
