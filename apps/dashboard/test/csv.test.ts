import { describe, expect, it } from "bun:test";
import { csvFileName, isoTime, lastDays, spanOf, toCsv } from "../src/csv.ts";

/** The file without its byte order mark, split into lines. */
const lines = (text: string) => text.slice(1).split("\r\n");
const one = (value: string | number | boolean | null | undefined) => lines(toCsv([{ label: "v", value: () => value }], [0]))[1];

describe("toCsv", () => {
  it("starts with a byte order mark and ends every line with CRLF", () => {
    expect(
      toCsv(
        [
          { label: "Día", value: (r: { d: string; n: number }) => r.d },
          { label: "Sesiones", value: (r) => r.n },
        ],
        [{ d: "2026-12-01", n: 1234567 }],
      ),
    ).toBe("\uFEFFDía,Sesiones\r\n2026-12-01,1234567\r\n");
  });

  it("quotes commas, quotes and line breaks, doubling the quotes", () => {
    expect(one("a,b")).toBe('"a,b"');
    expect(one('say "hi"')).toBe('"say ""hi"""');
    expect(toCsv([{ label: "v", value: () => "two\nlines\r\nhere" }], [0])).toBe('\uFEFFv\r\n"two\nlines\r\nhere"\r\n');
  });

  it("keeps accents and other scripts as they are", () => {
    expect(one("Instalación ñandú 東京")).toBe("Instalación ñandú 東京");
  });

  it.each(["=1+1", "+34 600", "-2+3", "@SUM(A1)", "\tcmd", "\rcmd"])("disarms text a spreadsheet would run: %j", (text) => {
    expect(one(text)?.replace(/^"/, "").startsWith("'")).toBe(true);
  });

  it("escapes a formula that also needs quoting, and headers that come from clients", () => {
    expect(one('=HYPERLINK("https://example.invalid","x")')).toBe(`"'=HYPERLINK(""https://example.invalid"",""x"")"`);
    expect(lines(toCsv([{ label: "=name", value: () => 1 }], []))[0]).toBe("'=name");
  });

  it("escapes a formula that Excel would find when it splits the file on semicolons", () => {
    expect(one("promo;=1+1")).toBe("promo;'=1+1");
    expect(one("a; @SUM(A1);b;c")).toBe("a; '@SUM(A1);b;c");
    expect(one("a\n=1")).toBe(`"a\n'=1"`);
    expect(one("a=b;c-d")).toBe("a=b;c-d");
  });

  it("writes real numbers untouched, with a dot and no grouping", () => {
    expect(one(-12.5)).toBe("-12.5");
    expect(one(1234567.891)).toBe("1234567.891");
    expect(one(0)).toBe("0");
    expect(one(false)).toBe("false");
  });

  it("leaves unknown values empty rather than zero or a dash", () => {
    expect(one(null)).toBe("");
    expect(one(undefined)).toBe("");
    expect(one(Number.NaN)).toBe("");
  });
});

describe("csv names and dates", () => {
  it("builds a file name from the app, report and range, replacing unsafe characters", () => {
    expect(csvFileName("Mi App: ../Niño", "top events", { from: "2026-12-01", to: "2026-12-07" })).toBe(
      "pulso-Mi-App-Niño-top-events-2026-12-01-2026-12-07.csv",
    );
    expect(csvFileName("///", "retention")).toBe(`pulso-retention-${new Date().toISOString().slice(0, 10)}.csv`);
  });

  it("covers the UTC days a view asks the server for", () => {
    expect(lastDays(7, Date.UTC(2026, 11, 21, 23, 59))).toEqual({ from: "2026-12-15", to: "2026-12-21" });
    expect(spanOf([{ day: "2026-01-01" }, { day: "2026-01-02" }])).toEqual({ from: "2026-01-01", to: "2026-01-02" });
    expect(spanOf([])).toBeUndefined();
    expect(isoTime(Date.UTC(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02T03:04:05.000Z");
    expect(isoTime(null)).toBeNull();
  });
});
