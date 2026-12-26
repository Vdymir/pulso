import { useState } from "react";

/**
 * How this browser shows the dashboard. They stay in the browser and not in the account: the admin token has no account,
 * and a phone and a desktop often want different ones. The first value of each is the default.
 */
const CHOICES = {
  mode: ["system", "light", "dark"],
  theme: ["pulso", "ocean", "ember", "iris", "graphite"],
  density: ["comfortable", "compact"],
  series: ["standard", "distinct"],
  motion: ["system", "reduced"],
  hours: ["auto", "12", "24"],
  period: ["last", "7", "30", "90"],
} as const;
type Name = keyof typeof CHOICES;
export type Choice<N extends Name> = (typeof CHOICES)[N][number];

export const THEMES = CHOICES.theme;

export const preference = <N extends Name>(name: N): Choice<N> => {
  const values: readonly string[] = CHOICES[name];
  const saved = localStorage.getItem(`pulso:${name}`);
  return (saved !== null && values.includes(saved) ? saved : values[0]) as Choice<N>;
};

/** Writes the look where the stylesheets read it. `index.html` does the same before the first paint. */
const applyAppearance = () => {
  for (const name of ["mode", "theme", "density", "series", "motion"] as const)
    document.documentElement.dataset[name] = preference(name);
};
applyAppearance();
// Another tab changed them.
window.addEventListener("storage", applyAppearance);

/** The range picked since the dashboard opened. Only a fixed default period needs it. */
export const visit: { days: number | null } = { days: null };

export const usePreference = <N extends Name>(name: N) => {
  const [value, setValue] = useState(() => preference(name));
  const change = (next: Choice<N>) => {
    localStorage.setItem(`pulso:${name}`, next);
    if (name === "period") visit.days = null;
    applyAppearance();
    setValue(next);
  };
  return [value, change] as const;
};

/** Spread it into the options of every formatter that writes an hour. "Automatic" leaves it to the language. */
export const clock = (): { hourCycle?: "h12" | "h23" } => {
  const hours = preference("hours");
  return hours === "auto" ? {} : { hourCycle: hours === "12" ? "h12" : "h23" };
};

// ───────── Start page ─────────

const START = "pulso:start";
const LAST_APP = "pulso:last-app";

/** "portfolio", "last" for the last app opened, or "app:" and the ID of an app. */
export const startPage = () => {
  const saved = localStorage.getItem(START) ?? "";
  return saved === "last" || saved.startsWith("app:") ? saved : "portfolio";
};
export const setStartPage = (value: string) => localStorage.setItem(START, value);
export const rememberApp = (id: string) => localStorage.setItem(LAST_APP, id);

/** The app to open first, or null for the portfolio. */
export const startApp = () => {
  const start = startPage();
  return start === "last" ? localStorage.getItem(LAST_APP) : start === "portfolio" ? null : start.slice("app:".length);
};
