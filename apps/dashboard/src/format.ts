const usd = new Intl.NumberFormat("es", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const usdCompact = new Intl.NumberFormat("es", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });
const compactFmt = new Intl.NumberFormat("es", { notation: "compact", maximumFractionDigits: 1 });
const intFmt = new Intl.NumberFormat("es");

export const money = (n: number | null | undefined) => (n === null || n === undefined ? "—" : usd.format(n));
export const moneyCompact = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : Math.abs(n) >= 10_000 ? usdCompact.format(n) : usd.format(n);
export const compact = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : Math.abs(n) >= 10_000 ? compactFmt.format(n) : intFmt.format(Math.round(n * 100) / 100);
export const int = (n: number | null | undefined) => (n === null || n === undefined ? "—" : intFmt.format(n));
export const pct = (r: number | null | undefined) => (r === null || r === undefined ? "—" : `${(r * 100).toFixed(1)} %`);
export const ms = (n: number | null | undefined, unit = "ms") => {
  if (n === null || n === undefined) return "—";
  if (unit === "ms") return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`;
  if (unit === "bytes") return `${compactFmt.format(n)} B`;
  return intFmt.format(Math.round(n * 1000) / 1000);
};
export const seconds = (s: number | null | undefined) => {
  if (s === null || s === undefined) return "—";
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s % 60)} s`;
};
export const date = (ts: number | null | undefined) =>
  ts ? new Date(ts).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" }) : "—";
export const shortDay = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("es", { day: "numeric", month: "short", timeZone: "UTC" });
};
export const ago = (ts: number | null | undefined) => {
  if (!ts) return "—";
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return "hace un momento";
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} d`;
};
