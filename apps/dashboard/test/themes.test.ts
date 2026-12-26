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

const luminance = (hex: string) =>
  [0.2126, 0.7152, 0.0722].reduce((total, weight, i) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return total + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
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
