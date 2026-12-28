import { describe, expect, it } from "bun:test";
import {
  ATTRIBUTION_MODELS,
  CAMPAIGN_FIELDS,
  attribution,
  campaignConversion,
  campaignValue,
  type AttributionQuery,
} from "../src/attribution.ts";
import { type DB, openDb } from "../src/db.ts";

/**
 * The attribution report spelled out over plain rows, to check its SQL on randomized data with the edge cases that
 * matter: legacy values stored before ingest cleaned them, opens before the session start, ties, goals before the
 * campaign and windows. It also has to agree with the conversion report, which shares its entries and windows.
 */
const DAY = 86_400_000;
const T = 1_700_000_000_000;
type Range = { from: number; to: number };
type Session = { id: string; user_key: string | null; started_at: number; last_seen: number };
type Event = {
  rowid: number;
  kind: string;
  name: string;
  ts: number;
  session_id: string | null;
  user_key: string | null;
  props: string | null;
};

/** A stored campaign field as ingest would keep it: text, or a number stored by an older client, cleaned. */
const valid = (value: unknown) => campaignValue(typeof value === "number" ? String(value) : value);

/** The plain rows of an app and the first session of each user, read once for all the reports checked on them. */
function load(db: DB, app: string) {
  const sessions = db.prepare("SELECT id, user_key, started_at, last_seen FROM sessions WHERE app_id=?").all(app) as Session[];
  const events = db
    .prepare("SELECT rowid, kind, name, ts, session_id, user_key, props FROM events WHERE app_id=?")
    .all(app) as Event[];
  const before = (a: Session, b: Session) => a.started_at - b.started_at || (a.id < b.id ? -1 : 1);
  const firstSessions = new Map<string, Session>();
  for (const s of sessions)
    if (s.user_key !== null) {
      const current = firstSessions.get(s.user_key);
      if (!current || before(s, current) < 0) firstSessions.set(s.user_key, s);
    }
  const opens = new Map<string, Event[]>();
  for (const e of events)
    if (e.kind === "track" && e.name === "campaign_open" && e.session_id !== null)
      opens.set(e.session_id, [...(opens.get(e.session_id) ?? []), e]);
  return { sessions, events, firstSessions, opens };
}

function reference({ sessions, events, firstSessions, opens }: ReturnType<typeof load>, range: Range, query: AttributionQuery) {
  const { model, by, goal } = query;
  const windowDays = query.windowDays ?? (model === "session" ? undefined : 30);
  const inRange = (s: Session) => s.started_at >= range.from && s.started_at <= range.to;
  const entries = model === "session" ? sessions.filter(inRange) : [...firstSessions.values()].filter(inRange);

  const goals = events.filter((e) => e.kind === "track" && e.name === goal);

  const groups = new Map<string | null, { count: number; converted: number }>();
  const unattributed = { count: 0, converted: 0 };
  for (const entry of entries) {
    const props = (e: Event) => (e.props ? (JSON.parse(e.props) as Record<string, unknown>) : {});
    // The first open of the session (by ts, then storage order) with a source, medium or campaign ingest would keep.
    const open = (opens.get(entry.id) ?? [])
      .sort((a, b) => a.ts - b.ts || a.rowid - b.rowid)
      .find((e) => CAMPAIGN_FIELDS.slice(0, 3).some((f) => valid(props(e)[f]) !== undefined));
    const anchor = open ? open.ts : entry.started_at;
    const until = windowDays === undefined ? Math.max(entry.last_seen, anchor) : anchor + windowDays * DAY;
    const converted =
      goal !== undefined &&
      goals.some(
        (e) =>
          e.ts >= range.from &&
          e.ts >= anchor &&
          e.ts <= until &&
          (windowDays === undefined ? e.session_id === entry.id : entry.user_key !== null && e.user_key === entry.user_key),
      );
    const target = open
      ? (() => {
          const key = valid(props(open)[by]) ?? null;
          const group = groups.get(key) ?? { count: 0, converted: 0 };
          groups.set(key, group);
          return group;
        })()
      : unattributed;
    target.count++;
    if (converted) target.converted++;
  }

  const rate = (part: number, total: number) => (goal && total > 0 ? Number((part / total).toFixed(4)) : null);
  const sorted = [...groups].sort((a, b) => b[1].count - a[1].count || String(a[0]).localeCompare(String(b[0])));
  const attributed = sorted.reduce((sum, [, g]) => sum + g.count, 0);
  return {
    model,
    by,
    goal: goal ?? null,
    total: attributed + unattributed.count,
    attributed,
    rows: sorted.slice(0, 100).map(([value, g]) => ({
      value,
      count: g.count,
      converted: goal ? g.converted : null,
      rate: rate(g.converted, g.count),
    })),
    otherRows: Math.max(0, sorted.length - 100),
    unattributed: {
      count: unattributed.count,
      converted: goal ? unattributed.converted : null,
      rate: rate(unattributed.converted, unattributed.count),
    },
  };
}

/** Deterministic generator (mulberry32), so a failure reproduces from its seed. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Clean values, plus values stored before ingest cleaned them: URLs, queries, emails, padding, long text, numbers,
// booleans, nested JSON, empty strings and JSON null.
const VALUES: unknown[] = [
  "newsletter",
  "ads",
  "partner",
  "  padded  ",
  "padded",
  "https://ads.example.invalid/c?id=1",
  "a=b",
  "who@example.invalid",
  "x".repeat(150),
  "",
  7,
  "7",
  1.5,
  true,
  { nested: "object" },
  [1, 2],
  null,
];

function seedApp(db: DB, app: string, rnd: () => number, sessions: number) {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
  const users = Math.max(1, Math.floor(sessions / 3));
  let n = 0;
  const event = (kind: string, name: string, ts: number, session: string | null, user: string | null, props?: unknown) =>
    db
      .prepare(
        "INSERT INTO events (id, app_id, kind, name, ts, received_at, session_id, user_key, props) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run(`${app}-e${n++}`, app, kind, name, ts, ts, session, user, props === undefined ? null : JSON.stringify(props));
  const campaign = () => {
    const props: Record<string, unknown> = {};
    for (const field of CAMPAIGN_FIELDS) if (rnd() < 0.6) props[field] = pick(VALUES);
    return props;
  };
  db.exec("BEGIN");
  for (let i = 0; i < sessions; i++) {
    const id = `s${i}`;
    // Some sessions have no user, and some users start two sessions at the same time (ties broken by id).
    const user = rnd() < 0.05 ? null : `anon:u${Math.floor(rnd() * users)}`;
    const start = rnd() < 0.1 ? T : T + Math.floor(rnd() * 20) * DAY + Math.floor(rnd() * 4) * 1000;
    db.prepare("INSERT INTO sessions (app_id, id, user_key, started_at, last_seen) VALUES (?,?,?,?,?)").run(
      app,
      id,
      user,
      start,
      start + Math.floor(rnd() * 3) * 1000,
    );
    event("screen", "home", start, id, user);
    // Zero to three opens: at the session start, before it (clock skew), later or at the same ts as another open.
    const opens = Math.floor(rnd() * 4);
    let ts = start + (rnd() < 0.2 ? -1000 : 0);
    for (let k = 0; k < opens; k++) {
      event("track", "campaign_open", ts, id, user, campaign());
      if (rnd() < 0.5) ts += 1000;
    }
    // Opens that never attribute: term or content only, an empty props object, or a screen with the same name.
    if (rnd() < 0.1) event("track", "campaign_open", start - 1, id, user, { term: "shoes", content: "banner" });
    if (rnd() < 0.05) event("track", "campaign_open", start - 1, id, user, {});
    if (rnd() < 0.05) event("screen", "campaign_open", start - 2, id, user, { source: "screen" });
    // Goals inside the session (before, at and after its opens, and past its last event), just before it, days before
    // it (before the period for some), outside any session, and around the 1-, 7- and 30-day window ends.
    if (rnd() < 0.3) event("track", "purchase", start + Math.floor(rnd() * 4 - 1) * 1000, id, user);
    if (rnd() < 0.1) event("track", "purchase", start - 2 * DAY, id, user);
    if (rnd() < 0.05) event("track", "purchase", start + DAY, null, user);
    if (rnd() < 0.1) event("track", "purchase", start + pick([1, 7, 30]) * DAY + Math.floor(rnd() * 3 - 1) * 1000, null, user);
  }
  // Campaign opens and goals for a session id that has no session row.
  event("track", "campaign_open", T, "ghost", "anon:u0", { source: "ghost" });
  event("track", "purchase", T, "ghost", "anon:u0");
  db.exec("COMMIT");
}

const RANGES: Range[] = [
  { from: T - DAY, to: T + 30 * DAY },
  // A later start leaves users whose first session falls before the period, and goals before it.
  { from: T + 5 * DAY, to: T + 15 * DAY },
  { from: T + 40 * DAY, to: T + 50 * DAY },
];

const compare = (db: DB, app: string) => {
  const rows = load(db, app);
  let checked = 0;
  for (const range of RANGES)
    for (const model of ATTRIBUTION_MODELS)
      for (const by of CAMPAIGN_FIELDS)
        for (const goal of [undefined, "purchase", "never"])
          for (const windowDays of [undefined, 1, 7]) {
            const query = { model, by, goal, windowDays };
            expect({ query, range, report: attribution(db, app, range, query) }).toEqual({
              query,
              range,
              report: reference(rows, range, query),
            });
            checked++;
          }
  return checked;
};

const setup = () => {
  const db = openDb(":memory:");
  for (const id of ["app", "other"])
    db.prepare("INSERT INTO apps (id, name, public_key, rc_webhook_auth, created_at) VALUES (?, ?, ?, 'rcw', 0)").run(
      id,
      id,
      `pk_${id}`,
    );
  return db;
};

describe("attribution report", () => {
  it("matches its definition on randomized data", () => {
    for (const seed of [1, 2, 3, 4]) {
      const db = setup();
      const rnd = random(seed);
      seedApp(db, "app", rnd, 400);
      // Same session ids in another app, which must not leak into the report.
      seedApp(db, "other", rnd, 100);
      const report = attribution(db, "app", RANGES[0]!, { model: "session", by: "source", goal: "purchase" });
      // The data exercises attributed and unattributed entries, legacy values and conversions.
      expect(report.attributed).toBeGreaterThan(0);
      expect(report.unattributed.count).toBeGreaterThan(0);
      expect(report.rows.some((r) => r.value === null)).toBe(true);
      expect(report.rows.some((r) => (r.converted ?? 0) > 0)).toBe(true);
      expect(compare(db, "app")).toBe(RANGES.length * 2 * CAMPAIGN_FIELDS.length * 9);
      db.close();
    }
  }, 60_000);

  it("counts the same entries and conversions as the conversion report", () => {
    const db = setup();
    seedApp(db, "app", random(7), 400);
    for (const range of RANGES)
      for (const model of ATTRIBUTION_MODELS)
        for (const goal of [undefined, "purchase"])
          for (const windowDays of [undefined, 1, 7, 30]) {
            const report = attribution(db, "app", range, { model, by: "source", goal, windowDays });
            const conversion = campaignConversion(db, "app", range, { model, goal, windowDays });
            expect(conversion.otherRows).toBe(0);
            // Conversion rows split each source by medium and campaign; adding them up gives the report's rows.
            const entries = (r: (typeof conversion.rows)[number] | typeof conversion.unattributed) =>
              model === "session" ? (r.sessions ?? 0) : r.users;
            const converted = (r: (typeof conversion.rows)[number] | typeof conversion.unattributed) =>
              model === "session" ? r.convertedSessions : r.converters;
            const bySource = new Map<string | null, { count: number; converted: number | null }>();
            for (const r of conversion.rows) {
              const row = bySource.get(r.source) ?? { count: 0, converted: goal ? 0 : null };
              row.count += entries(r);
              if (row.converted !== null) row.converted += converted(r) ?? 0;
              bySource.set(r.source, row);
            }
            const context = { range, model, goal, windowDays };
            expect({
              context,
              rows: new Map(report.rows.map((r) => [r.value, { count: r.count, converted: r.converted }])),
            }).toEqual({
              context,
              rows: bySource,
            });
            expect({ context, total: report.total, attributed: report.attributed }).toEqual({
              context,
              total: conversion.total,
              attributed: conversion.attributed,
            });
            expect({ context, count: report.unattributed.count, converted: report.unattributed.converted }).toEqual({
              context,
              count: entries(conversion.unattributed),
              converted: converted(conversion.unattributed),
            });
          }
    db.close();
  });

  it("keeps the first campaign of each session and each user's first session", () => {
    const db = setup();
    const event = (id: string, name: string, ts: number, session: string | null, user: string, props?: unknown) =>
      db
        .prepare(
          "INSERT INTO events (id, app_id, kind, name, ts, received_at, session_id, user_key, props) VALUES (?,?,'track',?,?,?,?,?,?)",
        )
        .run(id, "app", name, ts, ts, session, user, props === undefined ? null : JSON.stringify(props));
    const session = (id: string, user: string, start: number) =>
      db
        .prepare("INSERT INTO sessions (app_id, id, user_key, started_at, last_seen) VALUES ('app',?,?,?,?)")
        .run(id, user, start, start);
    // u1: two opens at the session start with the same ts; the one stored first wins.
    session("a", "u1", T);
    event("e1", "campaign_open", T, "a", "u1", { source: "first" });
    event("e2", "campaign_open", T, "a", "u1", { source: "second" });
    // u2: first session organic, the later one from a campaign, and a goal after both.
    session("b1", "u2", T);
    session("b2", "u2", T + DAY);
    event("e3", "campaign_open", T + DAY, "b2", "u2", { source: "later" });
    event("e4", "purchase", T + 2 * DAY, null, "u2");
    // u3: two sessions starting at the same time; the smaller id is the first session.
    session("c2", "u3", T);
    session("c1", "u3", T);
    event("e5", "campaign_open", T, "c2", "u3", { source: "c2" });
    event("e6", "campaign_open", T, "c1", "u3", { source: "https://legacy.example.invalid/?a=1", medium: "email" });
    const range = { from: T - DAY, to: T + 10 * DAY };
    expect(attribution(db, "app", range, { model: "first_user", by: "source", goal: "purchase" })).toEqual({
      model: "first_user",
      by: "source",
      goal: "purchase",
      total: 3,
      attributed: 2,
      // u3's first session is c1, whose legacy URL source is cleaned to an unknown source.
      rows: [
        { value: "first", count: 1, converted: 0, rate: 0 },
        { value: null, count: 1, converted: 0, rate: 0 },
      ],
      otherRows: 0,
      unattributed: { count: 1, converted: 1, rate: 1 },
    });
    expect(attribution(db, "app", range, { model: "session", by: "source" }).rows).toEqual([
      { value: "c2", count: 1, converted: null, rate: null },
      { value: "first", count: 1, converted: null, rate: null },
      { value: "later", count: 1, converted: null, rate: null },
      { value: null, count: 1, converted: null, rate: null },
    ]);
    expect(compare(db, "app")).toBeGreaterThan(0);
    db.close();
  });

  it("reports an empty app the same way", () => {
    const db = setup();
    expect(attribution(db, "app", RANGES[0]!, { model: "first_user", by: "source", goal: "purchase" })).toMatchObject({
      total: 0,
      attributed: 0,
      rows: [],
      unattributed: { count: 0, converted: 0, rate: null },
    });
    expect(compare(db, "app")).toBe(RANGES.length * 2 * CAMPAIGN_FIELDS.length * 9);
    db.close();
  });
});
