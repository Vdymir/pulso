// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "bun:test";
import { LineChart } from "../src/charts.tsx";

afterEach(cleanup);

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const series = [{ key: "v", label: "Value", color: "red" }];

/** The x coordinates of every point in an SVG path. */
const xs = (d: string) => [...d.matchAll(/[ML]([\d.]+),/g)].map((m) => Number(m[1]));

it("ends the area fill at the last full day while today is in progress", () => {
  const data = [
    { day: day(-2), v: 10 },
    { day: day(-1), v: 20 },
    { day: day(0), v: 1 },
  ];
  const { container } = render(<LineChart data={data} series={series} format={String} area />);
  const area = container.querySelector('path[opacity="0.1"]')?.getAttribute("d") ?? "";
  const line = container.querySelector('path[fill="none"]')?.getAttribute("d") ?? "";
  expect(area).not.toBe("");
  // Today is drawn apart as a dashed segment, so neither the line nor its fill reach it.
  expect(Math.max(...xs(area))).toBe(Math.max(...xs(line)));
});

it("fills each run of values on its own when there are gaps", () => {
  const data = [
    { day: day(-5), v: 10 },
    { day: day(-4), v: 12 },
    { day: day(-3), v: null },
    { day: day(-2), v: 8 },
    { day: day(-1), v: 9 },
  ];
  const { container } = render(<LineChart data={data} series={series} format={String} area />);
  const area = container.querySelector('path[opacity="0.1"]')?.getAttribute("d") ?? "";
  expect(area.match(/Z/g)).toHaveLength(2);
});
