// Wording shared by the recommendations and the activity log.
import { int } from "../format.ts";
import { locale, tr } from "../locale.ts";
import { clock } from "../preferences.ts";

export const DEPLOY_DOCS = tr("https://pulso.vdymirlabs.com/docs/deploy/", "https://pulso.vdymirlabs.com/es/docs/deploy/");

/** "1 app" or "3 apps". */
export const plural = (n: number, one: string, many: string) => `${int(n)} ${n === 1 ? one : many}`;
/** `plural` in the current language. */
export const count = (n: number, en: [one: string, many: string], es: [one: string, many: string]) =>
  tr(plural(n, ...en), plural(n, ...es));

/** "A", "A and B", "A, B and C". */
export const list = (items: string[]) => {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${tr("and", "y")} ${items.at(-1)}`;
};

export const quote = (s: string) => tr(`“${s}”`, `«${s}»`);

export const fullDate = (ts: number) =>
  new Date(ts).toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium", ...clock() });
