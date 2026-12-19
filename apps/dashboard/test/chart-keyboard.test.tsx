// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "bun:test";
import { ColumnChart, LineChart } from "../src/charts.tsx";

afterEach(cleanup);

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const data = Array.from({ length: 30 }, (_, i) => ({ day: day(i - 30), revenue: i + 1 }));

const live = (container: HTMLElement) => container.querySelector('[aria-live="polite"]')?.textContent ?? "";

it("gives a column chart a single Tab stop instead of one per day", () => {
  const { container } = render(<ColumnChart data={data} valueKey="revenue" label="Revenue" format={(v) => `$${v}`} />);
  const stops = container.querySelectorAll('[tabindex="0"]');
  expect(stops).toHaveLength(1);
  expect(stops[0]?.tagName.toLowerCase()).toBe("svg");
  expect(stops[0]?.getAttribute("aria-label")).toContain("arrow keys");
});

it("reads date and value of each column with the arrow keys", () => {
  const { container } = render(<ColumnChart data={data} valueKey="revenue" label="Revenue" format={(v) => `$${v}`} />);
  const svg = container.querySelector("svg") as SVGSVGElement;
  fireEvent.focus(svg);
  expect(live(container)).toBe("");

  fireEvent.keyDown(svg, { key: "ArrowLeft" });
  expect(live(container)).toContain("$30 Revenue");
  expect(container.querySelector(".tooltip")?.textContent).toContain("$30");

  fireEvent.keyDown(svg, { key: "ArrowLeft" });
  expect(live(container)).toContain("$29 Revenue");

  fireEvent.keyDown(svg, { key: "Home" });
  expect(live(container)).toContain("$1 Revenue");
  fireEvent.keyDown(svg, { key: "ArrowLeft" });
  expect(live(container)).toContain("$1 Revenue");

  fireEvent.keyDown(svg, { key: "End" });
  expect(live(container)).toContain("$30 Revenue");

  fireEvent.keyDown(svg, { key: "Escape" });
  expect(live(container)).toBe("");
  expect(container.querySelector(".tooltip")).toBeNull();
});

it("keeps the pointer tooltip on column charts", () => {
  const { container } = render(<ColumnChart data={data} valueKey="revenue" label="Revenue" format={(v) => `$${v}`} />);
  const zones = container.querySelectorAll('rect[fill="transparent"]');
  expect(zones).toHaveLength(30);
  fireEvent.pointerEnter(zones[4] as Element);
  expect(container.querySelector(".tooltip")?.textContent).toContain("$5");
  fireEvent.pointerLeave(zones[4] as Element);
  expect(container.querySelector(".tooltip")).toBeNull();
});

it("announces every series of a line chart for the selected day", () => {
  const rows = data.map((d) => ({ day: d.day, a: d.revenue, b: d.revenue * 2 }));
  const series = [
    { key: "a", label: "Alpha", color: "red" },
    { key: "b", label: "Beta", color: "blue" },
  ];
  const { container } = render(<LineChart data={rows} series={series} format={(v) => String(v)} />);
  const svg = container.querySelector("svg") as SVGSVGElement;
  fireEvent.keyDown(svg, { key: "ArrowRight" });
  expect(live(container)).toContain("Alpha 1, Beta 2");
  fireEvent.blur(svg);
  expect(live(container)).toBe("");
});
