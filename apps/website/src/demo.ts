import data from "./demo.json";

// Simulated FitTrack data. demo.mjs writes the JSON from the server's seed.
export const demo = data;

const DAY = 86_400_000;
const start = Date.parse(demo.from);
export const today = demo.users.length - 1;
export const dayAt = (index: number) => new Date(start + index * DAY);
export const indexOf = (day: string) => (Date.parse(day) - start) / DAY;
export const releases = demo.releases.map((release) => ({ ...release, index: indexOf(release.day) }));

export const latestRelease = releases.at(-1)!.label;
export const issueOf = (type: string) => demo.issues.find((item) => item.type === type)!;
/** The index of the first day in the daily counts of an issue, which cover the last 30 days. */
export const month = today + 1 - issueOf("RangeError").daily.length;

/** The first round number above every value, so that the scale can be read at a glance. */
export const ceiling = (values: number[]) => {
  const max = Math.max(...values, 1);
  const power = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((step) => step * power).find((step) => step >= max)!;
};

/** The same formats as the dashboard, with a real minus sign. */
export const formats = (es: boolean) => {
  const locale = es ? "es" : "en";
  const number = (options: Intl.NumberFormatOptions) => {
    const format = new Intl.NumberFormat(locale, options);
    return (value: number) => format.format(value).replace("-", "−");
  };
  const usd = { style: "currency", currency: "USD" } as const;
  const date = (options: Intl.DateTimeFormatOptions) => {
    const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
    return (value: Date | number | string) => format.format(new Date(value));
  };
  const share = number({ minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const points = number({ minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" });
  return {
    int: number({ maximumFractionDigits: 0 }),
    usd: number(usd),
    usdRound: number({ ...usd, maximumFractionDigits: 0 }),
    usdChange: number({ ...usd, signDisplay: "exceptZero" }),
    percent: (ratio: number) => share(ratio * 100) + (es ? " %" : "%"),
    points: (ratio: number) => points(ratio * 100),
    day: date({ day: "numeric", month: "short" }),
    longDay: date({ day: "numeric", month: "long" }),
    time: date({ hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }),
  };
};
