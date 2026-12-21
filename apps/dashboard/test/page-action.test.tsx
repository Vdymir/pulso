// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { PageAction } from "../src/section.tsx";
import { Shell } from "../src/shell.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("puts the main button of a page at the end of its head, and takes it away with the page", () => {
  vi.stubGlobal("fetch", async () => Response.json([]));
  const shell = (page: React.ReactNode) => (
    <Shell app={{ id: "demo", name: "Demo" }} nav={[]} current="reports" title="Reports">
      {page}
    </Shell>
  );
  const button = (
    <PageAction>
      <button type="button">New report</button>
    </PageAction>
  );
  const { rerender } = render(shell(button));
  expect(screen.getByRole("button", { name: "New report" }).parentElement?.className).toContain("page-head");
  rerender(shell(null));
  expect(screen.queryByRole("button", { name: "New report" })).toBeNull();
});

it("leaves the button in place where there is no shell", () => {
  render(
    <section aria-label="Alone">
      <PageAction>
        <button type="button">New report</button>
      </PageAction>
    </section>,
  );
  expect(screen.getByRole("region", { name: "Alone" }).textContent).toBe("New report");
});
