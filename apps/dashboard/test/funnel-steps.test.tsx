// @vitest-environment happy-dom
import { afterEach, expect, it, spyOn } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { App } from "../src/api.ts";
import { biggestLoss, FunnelsTab, losses } from "../src/tabs/Funnels.tsx";

const app = { id: "app_1", name: "Demo" } as unknown as App;
const step = (name: string, users: number, conversion: number, stepConversion: number | null) => ({
  name,
  users,
  conversion,
  stepConversion,
  medianSecFromPrev: null,
});
const closed = [step("open", 200, 1, null), step("paywall", 54, 0.27, 0.27), step("buy", 40, 0.2, 40 / 54)];

const stub = (steps: unknown) =>
  spyOn(globalThis, "fetch").mockImplementation((async (url: string) =>
    Response.json(
      String(url).endsWith("/funnel") ? steps : { track: [{ name: "open" }, { name: "paywall" }, { name: "buy" }], screen: [] },
    )) as unknown as typeof fetch);

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("counts who left at each step and finds the biggest loss", () => {
  expect(losses(closed)).toEqual([146, 14]);
  expect(biggestLoss([146, 14])).toBe(0);
  // With one gap there is nothing to compare, and nobody left is not a loss.
  expect(biggestLoss([146])).toBe(-1);
  expect(biggestLoss([0, 0])).toBe(-1);
});

it("counts the loss of an open funnel from those who went on, not from the next step's size", () => {
  // 100 people did step 1 and 30 of them went on; another 90 entered at step 2.
  expect(losses([step("a", 100, 0.5, null), step("b", 120, 0.6, 0.3)])).toEqual([70]);
});

it("shows the result first, marks one loss and folds the definition", async () => {
  localStorage.setItem("pulso:funnel:app_1", JSON.stringify({ steps: ["open", "paywall", "buy"], windowHours: 24 }));
  stub(closed);
  const { container } = render(<FunnelsTab app={app} days={30} sub={[]} reloadApp={() => {}} />);
  expect(await screen.findByText("Biggest loss: 146 left here")).toBeTruthy();
  expect(screen.getByText("14 left here")).toBeTruthy();
  expect(container.querySelectorAll(".worst")).toHaveLength(1);
  expect(container.querySelector("details")?.open).toBe(false);
});

it("opens the definition when there is no funnel and folds it after calculating", async () => {
  stub(closed);
  const { container } = render(<FunnelsTab app={app} days={30} sub={[]} reloadApp={() => {}} />);
  expect(screen.getByText("No funnel yet.")).toBeTruthy();
  const details = container.querySelector("details")!;
  expect(details.open).toBe(true);
  await screen.findAllByRole("option", { name: "open" });
  fireEvent.change(screen.getByLabelText("Step 1"), { target: { value: "open" } });
  fireEvent.change(screen.getByLabelText("Step 2"), { target: { value: "buy" } });
  fireEvent.click(screen.getByText("Calculate"));
  await waitFor(() => expect(details.open).toBe(false));
  expect(document.activeElement?.textContent).toBe("Edit funnel");
  // A change after the calculation says that the result is older.
  fireEvent.change(screen.getByLabelText("Window, in hours"), { target: { value: "48" } });
  expect(screen.getByText("The result above is from before these changes.")).toBeTruthy();
});
