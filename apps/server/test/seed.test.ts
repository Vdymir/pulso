import { afterAll, beforeAll, describe, expect, it, setSystemTime } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the demo seeds into a throwaway database file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the demo seeds into a throwaway database file.
import { join } from "node:path";
import { AUTOCAPTURE_EVENTS, isAutocaptureEvent } from "../src/autocapture.ts";
import { type DB, openDb } from "../src/db.ts";
import { seedDemo, type SeedResult, seedScale } from "../src/seed.ts";
import { createSurveys } from "../src/surveys.ts";
import { compareVersions, DAY, nowMillis } from "../src/util.ts";

// The demo seeds into its own temporary database file, never into pulso.db.
const dir = mkdtempSync(join(tmpdir(), "pulso-seed-"));
let db: DB;
let first: SeedResult[];
const count = (sql: string, ...params: string[]) => Number((db.prepare(sql).get(...params) as { n: number }).n);
const appId = (name: string) => first.find((r) => r.name === name)!.appId!;
const totals = () =>
  ["apps", "events", "surveys", "survey_responses", "revenue_events", "feedback", "experiments"].map((table) =>
    count(`SELECT COUNT(*) n FROM ${table}`),
  );

// The demo fills its 60 days up to the moment it runs. At this scale an NPS survey only gets a handful of answers, so
// the tests seed at a fixed time to check the same data on every run.
const SEEDED_AT = Date.UTC(2026, 0, 15, 12);

// Seeding all three apps can exceed Bun’s five-second default on shared CI runners.
beforeAll(() => {
  db = openDb(join(dir, "demo.db"));
  setSystemTime(SEEDED_AT);
  try {
    first = seedDemo(db, { scale: 0.2 });
  } finally {
    setSystemTime();
  }
}, 30_000);
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("demo seed", () => {
  it("creates the three demo apps", () => {
    expect(first.map((r) => [r.name, r.skipped])).toEqual([
      ["FitTrack", false],
      ["Recipes+", false],
      ["Notes Pro", false],
    ]);
  });

  it("adds nothing when it runs again", () => {
    const before = totals();
    const again = seedDemo(db, { scale: 0.2 });
    expect(again.every((r) => r.skipped)).toBe(true);
    expect(totals()).toEqual(before);
  });

  it("draws the same demo at any hour, up to the current time", () => {
    // What the first 59 days hold must not depend on when the demo was seeded.
    const past = (hour: number) => {
      const other = openDb(":memory:");
      const now = Date.UTC(2026, 0, 15, hour);
      setSystemTime(now);
      try {
        seedDemo(other, { scale: 0.05 });
        return other
          .prepare("SELECT kind, name, ts, platform, app_version FROM events WHERE ts < ? ORDER BY ts, kind, name, platform")
          .all(Date.UTC(2026, 0, 14));
      } finally {
        setSystemTime();
        other.close();
      }
    };
    const early = past(1);
    expect(early.length).toBeGreaterThan(1000);
    expect(past(22)).toEqual(early);
  }, 30_000);

  it("seeds draft, active and stopped surveys with varied outcomes", () => {
    const surveys = createSurveys(db);
    const all = first.flatMap((r) => surveys.list(r.appId!));
    expect(new Set(all.map((s) => s.status))).toEqual(new Set(["draft", "active", "stopped"]));
    expect(new Set(all.map((s) => s.name)).size).toBe(all.length);
    for (const survey of all) {
      if (survey.status === "draft") {
        expect(survey.counts).toEqual({ shown: 0, dismissed: 0, completed: 0 });
        continue;
      }
      expect(survey.startedAt).toBeLessThan(nowMillis() - DAY);
      if (survey.status === "stopped") expect(survey.stoppedAt).toBeGreaterThan(survey.startedAt!);
      expect(survey.counts.shown).toBeGreaterThan(0);
      expect(survey.counts.completed).toBeGreaterThan(0);
      expect(survey.counts.dismissed).toBeGreaterThan(0);
      expect(survey.counts.completed + survey.counts.dismissed).toBeLessThanOrEqual(survey.counts.shown);
    }
    const rates = all.filter((s) => s.status !== "draft").map((s) => s.counts.completed / s.counts.shown);
    expect(Math.max(...rates) - Math.min(...rates)).toBeGreaterThan(0.1);
  });

  it("gives each app's NPS a different score and keeps text answers", () => {
    const surveys = createSurveys(db);
    const nps = (app: string, name: string) => {
      const survey = surveys.list(appId(app)).find((s) => s.name === name)!;
      const result = surveys.results(survey).questions.find((q) => q.type === "nps");
      return result?.type === "nps" ? result.score : null;
    };
    const fitTrack = nps("FitTrack", "Quarterly NPS");
    const recipes = nps("Recipes+", "Recipes+ NPS");
    expect(fitTrack).not.toBeNull();
    expect(recipes).not.toBeNull();
    expect(fitTrack!).toBeGreaterThan(recipes!);
    const texts = count("SELECT COUNT(*) n FROM survey_responses WHERE kind = 'completed' AND answers LIKE '%\"comment\"%'");
    expect(texts).toBeGreaterThan(0);
  });

  it("respects each survey's targeting", () => {
    const search = createSurveys(db)
      .list(appId("Recipes+"))
      .find((s) => s.name === "Search quality")!;
    const rows = db.prepare("SELECT DISTINCT platform, app_version FROM survey_responses WHERE survey_id = ?").all(search.id) as {
      platform: string;
      app_version: string;
    }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.platform).toBe("android");
      expect(compareVersions(r.app_version, "1.9.0")).toBeGreaterThanOrEqual(0);
    }
  });

  it("stores autocapture events with only their allowed props", () => {
    const rows = db
      .prepare(
        `SELECT name, props FROM events WHERE kind = 'track'
         AND name IN ('app_installed', 'app_updated', 'app_opened', 'app_backgrounded', 'element_clicked')`,
      )
      .all() as { name: string; props: string | null }[];
    expect(new Set(rows.map((r) => r.name)).size).toBe(5);
    for (const { name, props } of rows) {
      if (!isAutocaptureEvent(name)) throw new Error(name);
      const allowed: Record<string, "string" | "boolean"> = AUTOCAPTURE_EVENTS[name];
      for (const [field, value] of Object.entries(JSON.parse(props ?? "{}") as Record<string, unknown>))
        expect<string>(typeof value).toBe(allowed[field] ?? "a field that is not allowed");
    }
  });

  it("sends app_opened with fromBackground from the mobile apps only", () => {
    const opened = (app: string) =>
      (
        db.prepare("SELECT props FROM events WHERE app_id = ? AND kind = 'track' AND name = 'app_opened'").all(appId(app)) as {
          props: string;
        }[]
      ).map((r) => JSON.parse(r.props) as Record<string, unknown>);
    for (const app of ["FitTrack", "Recipes+"]) {
      const props = opened(app);
      expect(props.every((p) => Object.keys(p).join() === "fromBackground" && typeof p.fromBackground === "boolean")).toBe(true);
      expect(new Set(props.map((p) => p.fromBackground))).toEqual(new Set([true, false]));
    }
    // Lifecycle autocapture never runs on the web: Notes Pro reports clicks instead.
    expect(opened("Notes Pro")).toEqual([]);
    const web = appId("Notes Pro");
    expect(count("SELECT COUNT(*) n FROM events WHERE app_id = ? AND name = 'element_clicked'", web)).toBeGreaterThan(0);
    expect(count("SELECT COUNT(*) n FROM events WHERE app_id = ? AND name LIKE 'app\\_%' ESCAPE '\\'", web)).toBe(0);
  });

  it("installs once per user and only ever updates to a newer version", () => {
    const app = appId("FitTrack");
    const users = count("SELECT COUNT(DISTINCT anonymous_id) n FROM events WHERE app_id = ?", app);
    const installs = count("SELECT COUNT(*) n FROM events WHERE app_id = ? AND name = 'app_installed'", app);
    const installed = count("SELECT COUNT(DISTINCT anonymous_id) n FROM events WHERE app_id = ? AND name = 'app_installed'", app);
    expect(installs).toBe(installed);
    expect(installs).toBe(users);
    const updates = db.prepare("SELECT props FROM events WHERE app_id = ? AND name = 'app_updated'").all(app) as {
      props: string;
    }[];
    expect(updates.length).toBeGreaterThan(0);
    for (const { props } of updates) {
      const p = JSON.parse(props) as { version: string; previousVersion: string; build: string; previousBuild: string };
      expect(compareVersions(p.version, p.previousVersion)).toBeGreaterThan(0);
      expect(p.build).not.toBe(p.previousBuild);
    }
  });

  it("reads the scale of the demo from the command line", () => {
    expect(seedScale([])).toBe(1);
    expect(seedScale(["--scale", "0.1"])).toBe(0.1);
    for (const bad of ["0", "-1", "2", "all", ""]) expect(() => seedScale([`--scale=${bad}`])).toThrow("--scale must be");
    expect(() => seedScale(["--size", "1"])).toThrow();
  });
});
