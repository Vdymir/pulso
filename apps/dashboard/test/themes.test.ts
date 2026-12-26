// @vitest-environment happy-dom
import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { THEMES } from "../src/preferences.ts";

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

type Pair = [light: string, dark: string];
/** The light and dark color of every token in the rule of a theme. */
const tokensOf = (css: string, theme: string) => {
  const rule = css.split(`[data-theme="${theme}"] {`)[1]?.split("\n}")[0] ?? "";
  return new Map(
    [...rule.matchAll(/--([\w-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/g)].map(
      ([, name, light, dark]) => [name, [light, dark]] as [string, Pair],
    ),
  );
};

type Rgb = [number, number, number];
const linear = (hex: string) =>
  [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
const apply = (matrix: Rgb[], [x, y, z]: Rgb) => matrix.map(([a, b, c]) => a * x + b * y + c * z) as Rgb;
const luminance = (hex: string) => apply([[0.2126, 0.7152, 0.0722]], linear(hex))[0];
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

const SURFACES = ["sheet", "rail", "raised", "well"];
/** Text needs 4.5:1 and marks 3:1 (WCAG 1.4.3 and 1.4.11). */
const NEEDED: [front: string, backs: string[], ratio: number][] = [
  ["ink", SURFACES, 7],
  ["ink-2", SURFACES, 4.5],
  ["ink-3", SURFACES, 4.5],
  ["accent", [...SURFACES, "accent-wash"], 4.5],
  ["accent-ink", ["accent", "accent-hover"], 4.5],
  ["critical", [...SURFACES, "critical-wash"], 4.5],
  ["warning", [...SURFACES, "warning-wash"], 4.5],
  ["good", SURFACES, 4.5],
  ["control", ["sheet", "raised"], 3],
  ["trace", ["sheet"], 3],
  ["warning-mark", ["sheet"], 3],
];

const base = tokensOf(read("tokens.css"), "pulso");
const themes = read("styles/themes.css");

it.each([...THEMES])("stays readable in light and dark (%s)", (theme) => {
  const own = theme === "pulso" ? base : tokensOf(themes, theme);
  expect(own.size).toBeGreaterThan(15);
  const colors = new Map([...base, ...own]);
  const failures = NEEDED.flatMap(([front, backs, ratio]) =>
    backs.flatMap((back) =>
      (["light", "dark"] as const).flatMap((mode, i) => {
        const got = contrast(colors.get(front)![i]!, colors.get(back)![i]!);
        return got < ratio ? [`${mode}: --${front} on --${back} is ${got.toFixed(2)}, needs ${ratio}`] : [];
      }),
    ),
  );
  expect(failures).toEqual([]);
});

it("keeps the alert and series colors out of the themes", () => {
  expect(themes.match(/--(critical|warning|good|s\d)[\w-]*:/g)).toBeNull();
});

/** What people with each type of color blindness see, in linear RGB (Machado, Oliveira and Fernandes, 2009). */
const VISION: Record<string, Rgb[]> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};
const oklab = (rgb: Rgb) => {
  const cones = apply(
    [
      [0.4122214708, 0.5363325363, 0.0514459929],
      [0.2119034982, 0.6806995451, 0.1073969566],
      [0.0883024619, 0.2817188376, 0.6299787005],
    ],
    rgb.map((c) => Math.min(1, Math.max(0, c))) as Rgb,
  ).map(Math.cbrt) as Rgb;
  return apply(
    [
      [0.2104542553, 0.793617785, -0.0040720468],
      [1.9779984951, -2.428592205, 0.4505937099],
      [0.0259040371, 0.7827717662, -0.808675766],
    ],
    cones,
  );
};

it.each(["light", "dark"])("tells any two series apart with every type of color blindness (%s)", (mode) => {
  const i = mode === "light" ? 0 : 1;
  const rule = read("styles/display.css").split('[data-series="distinct"] {')[1]!.split("}")[0]!;
  const series = [...rule.matchAll(/light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)/g)].map((pair) => pair[i + 1]!);
  expect(series).toHaveLength(8);
  for (const color of series) expect(contrast(color, base.get("sheet")![i]!)).toBeGreaterThanOrEqual(3);
  const closest = Object.values(VISION).flatMap((matrix) => {
    const seen = series.map((color) => oklab(apply(matrix, linear(color))));
    return seen.flatMap((a, at) => seen.slice(at + 1).map((b) => 100 * Math.hypot(...a.map((v, j) => v - b[j]!))));
  });
  // 8 is what two neighbors need. The standard set, meant for legends in a fixed order, goes below 2 here.
  expect(Math.min(...closest)).toBeGreaterThan(10);
});
