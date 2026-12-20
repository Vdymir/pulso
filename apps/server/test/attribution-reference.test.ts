import { describe, expect, it } from "bun:test";
import { ATTRIBUTION_MODELS, CAMPAIGN_FIELDS, attribution, campaignValue, type AttributionQuery } from "../src/attribution.ts";
import { type DB, openDb } from "../src/db.ts";

/**
 * The attribution report used to join every entry session with every campaign open, which grew with sessions x campaign
 * opens. The query was rewritten to look up each session's first campaign on its own. These tests keep the original
 * query as the reference and check that the report is identical on randomized data with the edge cases that matter.
 */
const DAY = 86_400_000;
const T = 1_700_000_000_000;
type Range = { from: number; to: number };

/** The attribution report as it was before the rewrite, SQL and post-processing unchanged. */
function reference(db: DB, app: string, range: Range, query: AttributionQuery) {
  const { model, by, goal } = query;
  const path = `$.${by}`;
  const hasCampaign = CAMPAIGN_FIELDS.slice(0, 3)
    .map((f) => `json_extract(props,'$.${f}') IS NOT NULL`)
    .join(" OR ");
  const entries =
    model === "session"
      ? `SELECT id, user_key, started_at FROM sessions WHERE app_id=?1 AND started_at BETWEEN ?2 AND ?3`
      : `SELECT id, user_key, started_at FROM (
           SELECT id, user_key, started_at, row_number() OVER (PARTITION BY user_key ORDER BY started_at, id) position
           FROM sessions WHERE app_id=?1 AND user_key IS NOT NULL
         ) WHERE position=1 AND started_at BETWEEN ?2 AND ?3`;
  const goals =
    model === "session"
      ? `SELECT DISTINCT session_id k, NULL last FROM events
         WHERE ?5 IS NOT NULL AND app_id=?1 AND kind='track' AND name=?5 AND ts>=?2 AND session_id IS NOT NULL`
      : `SELECT user_key k, MAX(ts) last FROM events
         WHERE ?5 IS NOT NULL AND app_id=?1 AND kind='track' AND name=?5 AND ts>=?2 AND user_key IS NOT NULL GROUP BY user_key`;
  const goalJoin = model === "session" ? "g.k=s.id" : "g.k=s.user_key AND g.last>=s.started_at";
  const rows = db
    .prepare(
      `WITH s AS (${entries}),
       c AS (
         SELECT session_id, json_extract(props,?4) value,
           row_number() OVER (PARTITION BY session_id ORDER BY ts, rowid) position
         FROM events
         WHERE app_id=?1 AND kind='track' AND name='campaign_open' AND session_id IN (SELECT id FROM s) AND (${hasCampaign})
       ),
       g AS (${goals})
       SELECT c.session_id IS NOT NULL attributed, c.value value, COUNT(*) n, COUNT(g.k) converted
       FROM s LEFT JOIN c ON c.session_id=s.id AND c.position=1 LEFT JOIN g ON ${goalJoin}
       GROUP BY attributed, value`,
    )
    .all(app, range.from, range.to, path, goal ?? null) as { attributed: number; value: unknown; n: number; converted: number }[];

  const rate = (part: number, total: number) => (goal && total > 0 ? Number((part / total).toFixed(4)) : null);
  const groups = new Map<string | null, { count: number; converted: number }>();
  const unattributed = { count: 0, converted: 0 };
  for (const r of rows) {
    const target = r.attributed
      ? (() => {
          const key = campaignValue(typeof r.value === "number" ? String(r.value) : r.value) ?? null;
          const group = groups.get(key) ?? { count: 0, converted: 0 };
          groups.set(key, group);
          return group;
        })()
      : unattributed;
    target.count += Number(r.n);
    target.converted += Number(r.converted ?? 0);
  }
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
      start + 60_000,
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
    // Goals inside the session, just before it, days before it (before the period for some), and outside any session.
    if (rnd() < 0.3) event("track", "purchase", start + Math.floor(rnd() * 3 - 1) * 1000, id, user);
    if (rnd() < 0.1) event("track", "purchase", start - 2 * DAY, id, user);
    if (rnd() < 0.05) event("track", "purchase", start + DAY, null, user);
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
  let checked = 0;
  for (const range of RANGES)
    for (const model of ATTRIBUTION_MODELS)
      for (const by of CAMPAIGN_FIELDS)
        for (const goal of [undefined, "purchase", "never"]) {
          const query = { model, by, goal };
          expect({ query, range, report: attribution(db, app, range, query) }).toEqual({
            query,
            range,
            report: reference(db, app, range, query),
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

describe("attribution report rewrite", () => {
  it("matches the original query on randomized data", () => {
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
      expect(compare(db, "app")).toBe(RANGES.length * 2 * CAMPAIGN_FIELDS.length * 3);
      db.close();
    }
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
    expect(compare(db, "app")).toBe(RANGES.length * 2 * CAMPAIGN_FIELDS.length * 3);
    db.close();
  });
});
