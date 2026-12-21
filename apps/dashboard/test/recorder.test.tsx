// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "bun:test";
import { releaseFlags } from "../src/hooks.ts";
import { type Channel, crashFreeDomain, placeFlags, Recorder, RecorderTable } from "../src/recorder.tsx";
import type { ReleaseHealth } from "../src/tabs/Releases.tsx";

afterEach(cleanup);

const days = ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"];
const channels: Channel[] = [
  { name: "Active users", values: [1, 2, null, 4, 5], before: [9, 8, 7, 6, 5], format: String, reading: "12", note: "3 new" },
  { name: "Errors", kind: "bars", values: [0, 1, 2, 3, 4], format: String, reading: "10" },
];
const setup = (releases = [{ day: "2026-12-01", label: "3.2.1" }]) => {
  const { container } = render(<Recorder days={days} channels={channels} releases={releases} label="Vital signs by day" />);
  const surface = screen.getByRole("img", { name: /Vital signs by day/ });
  return { container, surface, said: () => container.querySelector("[aria-live]")?.textContent };
};
const users = () => screen.getByRole("group", { name: "Active users" });

it("has one Tab stop and reads every channel of a day with the keys", () => {
  const { container, surface, said } = setup();
  expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  expect(surface.getAttribute("aria-label")).toContain("arrow keys");
  fireEvent.keyDown(surface, { key: "End" });
  expect(said()).toBe("Dec 3: active users 5, errors 4");
  fireEvent.keyDown(surface, { key: "ArrowLeft" });
  expect(said()).toBe("Dec 2: active users 4, errors 3");
  fireEvent.keyDown(surface, { key: "Home" });
  expect(said()).toBe("Nov 29: active users 1, errors 0");
  fireEvent.keyDown(surface, { key: "Escape" });
  expect(said()).toBe("");
});

it("reads a missing day as a gap, never as zero", () => {
  const { container, surface, said } = setup();
  fireEvent.keyDown(surface, { key: "Home" });
  fireEvent.keyDown(surface, { key: "ArrowRight" });
  fireEvent.keyDown(surface, { key: "ArrowRight" });
  expect(said()).toBe("Dec 1: active users no data, errors 2");
  // Two stretches: the line does not cross the gap.
  const line = container.querySelector(".rec-line")?.getAttribute("d") ?? "";
  expect(line.match(/M/g)).toHaveLength(2);
});

it("swaps the readings for those of the day under the pointer, and back", () => {
  const { surface } = setup();
  expect(within(users()).getByText("12")).toBeTruthy();
  fireEvent.pointerMove(surface, { clientX: 0, pointerType: "mouse" });
  expect(within(users()).getByText("Nov 29")).toBeTruthy();
  expect(within(users()).getByText(/5 days before: 9/)).toBeTruthy();
  fireEvent.pointerLeave(surface, { pointerType: "mouse" });
  expect(within(users()).queryByText("Nov 29")).toBeNull();
});

it("draws the previous period only when it covers the same days", () => {
  const { container } = render(
    <Recorder days={days} channels={[{ ...(channels[0] as Channel), before: [1, 2] }]} label="Short" />,
  );
  expect(container.querySelector(".rec-ghost")).toBeNull();
  cleanup();
  expect(setup().container.querySelector(".rec-ghost")).toBeTruthy();
});

it("leaves out a release seen on the first day, which may be older than the range", () => {
  const { container } = setup([
    { day: "2026-11-29", label: "3.2.0" },
    { day: "2026-12-01", label: "3.2.1" },
    { day: "2026-10-01", label: "3.1.0" },
  ]);
  expect(container.querySelectorAll(".rec-flag")).toHaveLength(1);
  const flags = [
    { day: days[0] as string, label: "3.2.0" },
    { day: days[2] as string, label: "3.2.1" },
  ];
  expect(placeFlags(flags, days, (i) => i * 100, 600).map((f) => f.label)).toEqual(["3.2.1"]);
});

it("keeps every release line but only writes the versions that fit, newest first", () => {
  const range = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10));
  const at = (i: number, label: string) => ({ day: range[i] as string, label });
  const x = (i: number) => (i + 0.5) * 20;
  const close = placeFlags([at(10, "1.0.0"), at(11, "1.0.1")], range, x, 600);
  expect(close.map((f) => [f.label, !!f.text])).toEqual([
    ["1.0.0", false],
    ["1.0.1", true],
  ]);
  const many = placeFlags(
    [3, 7, 11, 15, 19, 23, 27].map((i) => at(i, `1.${i}`)),
    range,
    x,
    600,
  );
  expect(many).toHaveLength(7);
  expect(many.filter((f) => f.text)).toHaveLength(3);
});

it("dates a release by its first session on any platform", () => {
  const health = {
    platforms: [
      { platform: "ios", releases: [{ version: "2.0", firstSeen: Date.UTC(2026, 11, 3, 23, 30) }] },
      {
        platform: "android",
        releases: [
          { version: "2.0", firstSeen: Date.UTC(2026, 11, 2, 1) },
          { version: "unknown", firstSeen: 1 },
          { version: "1.9", firstSeen: null },
        ],
      },
    ],
  } as unknown as ReleaseHealth;
  expect(releaseFlags(health)).toEqual([{ day: "2026-12-02", label: "2.0" }]);
});

it("starts a crash-free scale just under the lowest value", () => {
  expect(crashFreeDomain([1, 0.991, null])).toEqual([0.98, 1]);
  expect(crashFreeDomain([1], [0.93])).toEqual([0.9, 1]);
  expect(crashFreeDomain([0.2])).toEqual([0, 1]);
});

it("offers the same figures as a table, latest day first", () => {
  render(<RecorderTable days={days} channels={channels} />);
  const rows = screen.getAllByRole("row");
  expect(rows).toHaveLength(6);
  expect(rows[1]?.textContent).toContain("2026-12-03");
  expect(rows[3]?.textContent).toContain("—");
});
