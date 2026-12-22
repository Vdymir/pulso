// @vitest-environment happy-dom
import { afterEach, expect, it, spyOn } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import type { App } from "../src/api.ts";
import { averageRetention, RetentionTab } from "../src/tabs/Retention.tsx";

const cohorts = [
  { week: "2026-11-23", size: 300, retention: [1, 0.4, 0.3, 0.2] },
  { week: "2026-11-30", size: 100, retention: [1, 0.2, 0.05] },
  { week: "2026-12-07", size: 900, retention: [1, 0.01] },
  { week: "2026-12-14", size: 50, retention: [1] },
];

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("weighs each cohort by its users and leaves the current week out", () => {
  // (0.4 × 300 + 0.2 × 100) / 400: the third cohort is still in its week 1.
  expect(averageRetention(cohorts, 1)).toEqual({ ratio: 0.35, users: 400, cohorts: 2 });
  expect(averageRetention(cohorts, 2)?.ratio).toBeCloseTo(0.3);
  expect(averageRetention(cohorts, 3)).toBeNull();
  expect(averageRetention([], 1)).toBeNull();
});

it("leads with the averages and marks the week in progress without a color", async () => {
  spyOn(globalThis, "fetch").mockImplementation((async () => Response.json(cohorts)) as unknown as typeof fetch);
  const { container } = render(<RetentionTab app={{ id: "a" } as App} days={30} sub={[]} reloadApp={() => {}} />);
  expect(await screen.findByText("Back in week 1")).toBeTruthy();
  expect(screen.getByText("35.0%")).toBeTruthy();
  expect(screen.getByText("average of 2 cohorts, 400 users")).toBeTruthy();
  const open = [...container.querySelectorAll<HTMLElement>("td.open")];
  expect(open.map((cell) => cell.textContent)).toEqual(["20.0%", "5.0%", "1.0%", "100.0%"]);
  expect(open.some((cell) => cell.getAttribute("style"))).toBe(false);
});
