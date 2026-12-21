// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { App } from "../src/api.ts";
import { arrived, LiveTab } from "../src/tabs/Live.tsx";

const app = { id: "app_1", name: "Demo", platforms: "ios" } as unknown as App;
const row = (id: string, name = id) => ({
  id,
  received_at: Date.now(),
  kind: "track",
  name,
  platform: "ios",
  app_version: "1.0",
  props: '{"plan":"pro"}',
});
let answer = [row("first")];

const poll = async () => {
  await act(async () => {
    jest.advanceTimersByTime(3000);
  });
  // The request and its answer settle over a few microtasks.
  for (let i = 0; i < 5; i++) await act(async () => {});
};
const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.querySelector("button")?.textContent);

beforeEach(async () => {
  answer = [row("first")];
  spyOn(globalThis, "fetch").mockImplementation((async () => Response.json(answer)) as unknown as typeof fetch);
  jest.useFakeTimers();
  render(<LiveTab app={app} days={30} filter={{}} sub={[]} appsChanged={() => {}} />);
  for (let i = 0; i < 5; i++) await act(async () => {});
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("counts only the rows that are not on screen", () => {
  expect(arrived([{ id: "a" }], [{ id: "c" }, { id: "b" }, { id: "a" }])).toBe(2);
  expect(arrived([{ id: "a" }], [{ id: "a" }])).toBe(0);
});

it("puts new rows on top while nobody is reading the list", async () => {
  expect(names()).toEqual(["first"]);
  answer = [row("second"), row("first")];
  await poll();
  expect(names()).toEqual(["second", "first"]);
  expect(screen.queryByRole("button", { name: "1 new" })).toBeNull();
});

it("holds new rows while the keyboard is in the list and shows them on request", async () => {
  screen.getByRole("button", { name: "first" }).focus();
  answer = [row("third"), row("second"), row("first")];
  await poll();
  expect(names()).toEqual(["first"]);
  fireEvent.click(screen.getByRole("button", { name: "2 new" }));
  expect(names()).toEqual(["third", "second", "first"]);
});

it("opens a row in place and keeps it open when more arrive", async () => {
  const button = screen.getByRole("button", { name: "first" });
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector("pre")?.textContent).toContain('"plan": "pro"');
  answer = [row("second"), row("first")];
  await poll();
  expect(document.querySelector("pre")).not.toBeNull();
});
