/**
 * CSV downloads of the aggregated reports, built in the browser from the data a view already loaded.
 * Values are raw (dot decimals, no thousands separators, ISO 8601 dates) so spreadsheets can compute with them.
 */

export type CsvValue = string | number | boolean | null | undefined;

/** One exported column: what to read from a row, under which header. */
export interface CsvField<T> {
  label: string;
  value: (row: T) => CsvValue;
}

/**
 * Event names, campaign names and the like come from public clients: a spreadsheet would run a cell starting with
 * one of these as a formula, so it gets a leading quote.
 */
const FORMULA = /^[=+\-@\t\r]/;
/**
 * The same inside a cell. Excel set to a language with decimal commas splits an opened file on semicolons and
 * ignores the quotes there, so what follows one starts a new cell.
 */
const SPLIT_FORMULA = /([;\t\r\n]\s*)(?=[=+\-@])/g;

const cell = (value: CsvValue) => {
  if (value === null || value === undefined) return "";
  // Numbers are ours, not client text: a negative one must stay a number.
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return String(value);
  const inner = value.replace(SPLIT_FORMULA, "$1'");
  const text = FORMULA.test(value) ? `'${inner}` : inner;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** RFC 4180 text with CRLF line ends, preceded by a byte order mark so Excel reads it as UTF-8. */
export const toCsv = <T>(fields: CsvField<T>[], rows: readonly T[]) =>
  "\uFEFF" +
  [fields.map((f) => cell(f.label)), ...rows.map((row) => fields.map((f) => cell(f.value(row))))]
    .map((line) => `${line.join(",")}\r\n`)
    .join("");

const DAY = 86_400_000;
export const isoDay = (ts: number) => new Date(ts).toISOString().slice(0, 10);
/** Full ISO 8601 timestamp, or an empty cell when there is none. */
export const isoTime = (ts: number | null | undefined) => (ts ? new Date(ts).toISOString() : null);

export interface DayRange {
  from: string;
  to: string;
}

/** The UTC days a "last N days" view covers: today and the N - 1 days before it, as the server counts them. */
export const lastDays = (days: number, now = Date.now()): DayRange => ({ from: isoDay(now - (days - 1) * DAY), to: isoDay(now) });

/** The days of a daily series, first to last. */
export const spanOf = (rows: readonly { day: string }[]): DayRange | undefined => {
  const from = rows[0]?.day;
  const to = rows.at(-1)?.day;
  return from && to ? { from, to } : undefined;
};

/** Keeps letters, digits, dots and underscores; anything else could be unsafe in a file name. */
const safe = (part: string) =>
  part
    .replace(/\.{2,}/g, "-")
    .replace(/[^\p{L}\p{M}\p{N}._]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);

export const csvFileName = (app: string, report: string, range?: DayRange) =>
  `${["pulso", app, report, ...(range ? [range.from, range.to] : [isoDay(Date.now())])].map(safe).filter(Boolean).join("-")}.csv`;

export const downloadFile = (name: string, text: string) => {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoking at once can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
