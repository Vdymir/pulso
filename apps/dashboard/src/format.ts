import { locale, tr, decimal } from "./locale.ts";
import { clock, preference } from "./preferences.ts";
const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const usdCompact = new Intl.NumberFormat(locale, {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});
const compactFmt = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
const intFmt = new Intl.NumberFormat(locale);

export const money = (n: number | null | undefined) => (n === null || n === undefined ? "—" : usd.format(n));
export const moneyCompact = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : Math.abs(n) >= 10_000 ? usdCompact.format(n) : usd.format(n);
export const compact = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : Math.abs(n) >= 10_000 ? compactFmt.format(n) : intFmt.format(Math.round(n * 100) / 100);
export const int = (n: number | null | undefined) => (n === null || n === undefined ? "—" : intFmt.format(n));
export const pct = (r: number | null | undefined) =>
  r === null || r === undefined ? "—" : `${decimal(r * 100, 1)}${tr("%", " %")}`;
export const ms = (n: number | null | undefined, unit = "ms") => {
  if (n === null || n === undefined) return "—";
  if (unit === "ms") return n >= 1000 ? `${decimal(n / 1000, 2)} s` : `${Math.round(n)} ms`;
  if (unit === "bytes") return `${compactFmt.format(n)} B`;
  return intFmt.format(Math.round(n * 1000) / 1000);
};
export const seconds = (s: number | null | undefined) => {
  if (s === null || s === undefined) return "—";
  // Rounded first: rounding only the rest turned 539.7 into "8 min 60 s".
  const total = Math.round(s);
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)} min ${total % 60} s`;
};
export const date = (ts: number | null | undefined) =>
  ts ? new Date(ts).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", ...clock() }) : "—";
/** An hour of the day from 0 to 23, such as "15:00", or "3:00 PM" for people who chose 12 hours. */
export const hourOfDay = (hour: number) =>
  preference("hours") === "12"
    ? new Date(2000, 0, 1, hour).toLocaleTimeString(locale, { timeStyle: "short", ...clock() })
    : `${String(hour).padStart(2, "0")}:00`;
export const shortDay = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });
};
/** Formats a comma-joined SQL list (GROUP_CONCAT) as sorted, readable text, such as "3.1.0, 3.2.0, 3.10.0". */
export const list = (joined: string | null | undefined) => {
  const items = (joined ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length ? items.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).join(", ") : "—";
};

/** How long ago something happened. The number never wraps away from its unit. */
export const ago = (ts: number | null | undefined, now = Date.now()) => {
  if (!ts) return "—";
  const s = (now - ts) / 1000;
  if (s < 60) return tr("just now", "hace un momento");
  if (s < 3600) return tr(`${Math.round(s / 60)}\u00a0min ago`, `hace ${Math.round(s / 60)}\u00a0min`);
  if (s < 86400) return tr(`${Math.round(s / 3600)}\u00a0h ago`, `hace ${Math.round(s / 3600)}\u00a0h`);
  return tr(`${Math.round(s / 86400)}\u00a0d ago`, `hace ${Math.round(s / 86400)}\u00a0d`);
};

/** Net revenue of a day: its sales plus its refunds, which come as negative amounts. */
export const netOf = (day: { revenue: number | null; refunds?: number | null }) => (day.revenue ?? 0) + (day.refunds ?? 0);

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"];
/** A size in the largest unit that fits. The number never wraps away from its unit. */
export const size = (bytes: number | null) => {
  if (bytes === null) return "—";
  const unit = bytes < 1 ? 0 : Math.min(Math.floor(Math.log2(bytes) / 10), UNITS.length - 1);
  return `${decimal(bytes / 1024 ** unit, unit ? 1 : 0)}\u00a0${UNITS[unit]}`;
};

/** "1 open issue", "3 open issues": the count and the word that agrees with it. */
export const counted = (n: number | null | undefined, one: string, many: string) => `${int(n)} ${n === 1 ? one : many}`;

const PLATFORMS: Record<string, string> = { ios: "iOS", android: "Android", web: "Web", macos: "macOS", node: "Node" };
/** Platform identifiers as their makers write them. Unknown ones stay as the SDK sent them. */
export const platformName = (id: string) =>
  Object.hasOwn(PLATFORMS, id) ? (PLATFORMS[id] as string) : id === "unknown" ? tr("Unknown", "Desconocida") : id;
