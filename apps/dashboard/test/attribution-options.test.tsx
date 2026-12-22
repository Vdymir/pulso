// @vitest-environment happy-dom
import { afterEach, expect, it, spyOn } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { App } from "../src/api.ts";
import { AttributionTab } from "../src/tabs/Attribution.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("keeps the labels of the report on screen until the next one arrives", async () => {
  // Reports of first users answer at once and reports of sessions never do.
  spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    const path = String(url);
    if (path.includes("/events")) return Response.json({ track: [], screen: [] });
    if (path.includes("model=session")) return new Promise<Response>(() => {});
    if (path.includes("/conversion")) return Response.json({ total: 0, rows: [], otherRows: 0, unattributed: {} });
    return Response.json({
      model: "first_user",
      by: "source",
      goal: null,
      total: 10,
      attributed: 6,
      rows: [{ value: "newsletter", count: 6, converted: null, rate: null }],
      otherRows: 0,
      unattributed: { count: 4, converted: null, rate: null },
    });
  }) as unknown as typeof fetch);
  const { container } = render(<AttributionTab app={{ id: "a" } as App} days={30} sub={[]} reloadApp={() => {}} />);
  expect(await screen.findByText("6 new users")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "session" } });
  // 6 new users must not read as 6 sessions.
  expect(screen.getByText("6 new users")).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "New users" })).toBeTruthy();
  expect(container.querySelector("details")?.open).toBe(false);
});
