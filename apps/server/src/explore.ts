import { z } from "zod";
import { type DB, parse } from "./db.ts";
import { furthestAttempt, openProgress, type Step } from "./funnel.ts";
import { percentile } from "./util.ts";

/**
 * Advanced funnels and session path exploration. Every query is scoped to one app and one date range, and paths read
 * a capped sample of sessions, so the cost stays bounded however much data an app holds.
 */

type Range = { from: number; to: number };

// ───────── Request validators ─────────

/** One condition on an event property. `exists`/`not_exists` ignore `value`. */
export const propertyFilterSchema = z.object({
  property: z.string().min(1).max(120),
  op: z.enum(["eq", "neq", "contains", "gt", "lt", "exists", "not_exists"]).default("eq"),
  value: z.union([z.string().max(200), z.number(), z.boolean()]).optional(),
});
export type PropertyFilter = z.output<typeof propertyFilterSchema>;
const filtersSchema = z.array(propertyFilterSchema).max(5).default([]);

/** A funnel step: an event name, or an event name with property filters. */
export const funnelStepSchema = z.union([
  z.string().min(1).max(120),
  z.object({ event: z.string().min(1).max(120), where: filtersSchema }),
]);

export const funnelSchema = z.object({
  steps: z.array(funnelStepSchema).min(2).max(10),
  days: z.number().default(30),
  windowHours: z
    .number()
    .min(1)
    .max(24 * 90)
    .default(24),
  /** closed: users enter at step 1 (default). open: users may enter at any step. */
  mode: z.enum(["closed", "open"]).default("closed"),
});
export type FunnelInput = z.output<typeof funnelSchema>;

export const breakdownSchema = funnelSchema.extend({ by: z.enum(["platform", "app_version"]) });

export const pathsSchema = z.object({
  /** The anchor event. Paths start (forward) or end (backward) at its first match in each session. */
  event: z.string().min(1).max(120),
  where: filtersSchema,
  direction: z.enum(["forward", "backward"]).default("forward"),
  depth: z.number().int().min(1).max(6).default(3),
  /** Children kept per node; the rest merge into one "other" node. */
  branches: z.number().int().min(1).max(10).default(5),
  kind: z.enum(["all", "screen", "track"]).default("all"),
  /** Collapse consecutive repeats of the same event (Home → Home → Paywall becomes Home → Paywall). */
  collapseRepeats: z.boolean().default(true),
  days: z.number().default(30),
});
export type PathsInput = z.output<typeof pathsSchema>;

// ───────── Property filters ─────────

type Props = Record<string, unknown> | null;

const scalar = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
};

/** True when `props` satisfies the filter. A missing property only satisfies `neq` and `not_exists`. */
export const matchesFilter = (props: Props, f: PropertyFilter): boolean => {
  const raw = props && Object.hasOwn(props, f.property) ? props[f.property] : undefined;
  const actual = scalar(raw);
  const expected = scalar(f.value) ?? "";
  switch (f.op) {
    case "exists":
      return actual !== undefined;
    case "not_exists":
      return actual === undefined;
    case "eq":
      return actual === expected;
    case "neq":
      return actual !== expected;
    case "contains":
      return actual !== undefined && actual.toLowerCase().includes(expected.toLowerCase());
    case "gt":
    case "lt": {
      const a = Number(raw),
        b = Number(f.value);
      if (actual === undefined || !Number.isFinite(a) || !Number.isFinite(b)) return false;
      return f.op === "gt" ? a > b : a < b;
    }
  }
};

// ───────── Results ─────────

export type FunnelStepResult = {
  name: string;
  users: number;
  conversion: number | null;
  stepConversion: number | null;
  medianSecFromPrev: number | null;
};

export type PathNode = {
  id: number;
  parent: number | null;
  depth: number;
  /** event: a real event. end: the session ended (forward) or started (backward). other: merged smaller branches. */
  type: "event" | "end" | "other";
  name: string | null;
  sessions: number;
  /** Share of the anchor sessions that went through this node. */
  share: number | null;
};

/** Sessions sampled per path query, most recent first. */
export const PATH_SESSION_CAP = 5_000;
/** Events read per sampled session. Longer sessions are cut, which only affects anchors after this point. */
export const PATH_EVENTS_PER_SESSION = 1_000;
/** Segments returned by a funnel breakdown, largest first. */
export const BREAKDOWN_SEGMENTS = 15;

const round = (n: number | null, digits = 2) => (n === null || !Number.isFinite(n) ? null : Number(n.toFixed(digits)));
const ratio = (part: number, total: number) => (total > 0 ? round(part / total, 4) : null);
const medianSec = (xs: number[]) =>
  round(
    (percentile(
      [...xs].sort((a, b) => a - b),
      0.5,
    ) ?? NaN) / 1000,
    1,
  );

type Ev = { name: string; ts: number; props: Props; platform: string | null; app_version: string | null };

/** Accumulates per-user progress into the public step rows. */
const tally = (names: string[], mode: "closed" | "open") => {
  const users = names.map(() => 0);
  const continued = names.map(() => 0);
  const gaps: number[][] = names.map(() => []);
  let entered = 0;
  return {
    addClosed(times: number[]) {
      if (times.length === 0) return;
      entered++;
      times.forEach((t, i) => {
        users[i] = (users[i] ?? 0) + 1;
        if (i > 0) {
          continued[i] = (continued[i] ?? 0) + 1;
          gaps[i]?.push(t - (times[i - 1] as number));
        }
      });
    },
    addOpen(covered: boolean[], g: (number | undefined)[]) {
      if (!covered.some(Boolean)) return;
      entered++;
      covered.forEach((c, i) => {
        if (c) users[i] = (users[i] ?? 0) + 1;
        const gap = g[i];
        if (gap !== undefined) {
          continued[i] = (continued[i] ?? 0) + 1;
          gaps[i]?.push(gap);
        }
      });
    },
    get entered() {
      return entered;
    },
    rows: (): FunnelStepResult[] =>
      names.map((name, i) => ({
        name,
        users: users[i] ?? 0,
        // Closed funnels convert from step 1. Open funnels from every user who entered at any step.
        conversion: mode === "closed" ? (i === 0 ? 1 : ratio(users[i] ?? 0, users[0] ?? 0)) : ratio(users[i] ?? 0, entered),
        stepConversion: i === 0 ? (mode === "closed" ? 1 : null) : ratio(continued[i] ?? 0, users[i - 1] ?? 0),
        medianSecFromPrev: i === 0 ? null : medianSec(gaps[i] ?? []),
      })),
  };
};

export const createExplore = (db: DB) => {
  /** Streams the events of a funnel's step names, grouped by user, and calls `each` with every user's events. */
  const eachUser = (appId: string, input: FunnelInput, r: Range, each: (events: Ev[]) => void) => {
    const names = [...new Set(input.steps.map((s) => (typeof s === "string" ? s : s.event)))];
    const withProps = input.steps.some((s) => typeof s !== "string" && s.where.length > 0);
    const rows = db
      .prepare(
        `SELECT user_key, name, ts, ${withProps ? "props" : "NULL props"}, platform, app_version FROM events
         WHERE app_id = ? AND name IN (${names.map(() => "?").join(",")}) AND ts BETWEEN ? AND ? AND user_key IS NOT NULL
         ORDER BY user_key, ts, received_at, rowid`,
      )
      .iterate(appId, ...names, r.from, r.to) as Iterable<Omit<Ev, "props"> & { user_key: string; props: string | null }>;
    let current: string | null = null;
    let events: Ev[] = [];
    for (const row of rows) {
      if (row.user_key !== current) {
        if (current !== null) each(events);
        current = row.user_key;
        events = [];
      }
      const props = row.props ? (parse(row.props) as Props) : null;
      events.push({ name: row.name, ts: row.ts, props, platform: row.platform, app_version: row.app_version });
    }
    if (current !== null) each(events);
  };

  const stepsOf = (input: FunnelInput): Step<Ev>[] =>
    input.steps.map((s) =>
      typeof s === "string" || s.where.length === 0
        ? typeof s === "string"
          ? s
          : s.event
        : (e: Ev) => e.name === s.event && s.where.every((f) => matchesFilter(e.props, f)),
    );
  const namesOf = (input: FunnelInput) => input.steps.map((s) => (typeof s === "string" ? s : s.event));

  /** Runs a funnel and hands each user's result, with the event that let them enter, to `add`. */
  const run = (
    appId: string,
    input: FunnelInput,
    r: Range,
    add: (entry: Ev | undefined, apply: (t: ReturnType<typeof tally>) => void) => void,
  ) => {
    const steps = stepsOf(input);
    const windowMs = input.windowHours * 3_600_000;
    eachUser(appId, input, r, (events) => {
      if (input.mode === "open") {
        const p = openProgress(events, steps, windowMs);
        add(p.entry, (t) => t.addOpen(p.covered, p.gaps));
      } else {
        const a = furthestAttempt(events, steps, windowMs);
        add(a.entry, (t) => t.addClosed(a.times));
      }
    });
  };

  /**
   * Funnel conversion per step. Closed funnels follow `userProgress`; open funnels let users enter at any step (see
   * `openProgress`). Step filters only match events whose properties satisfy every condition.
   */
  const funnel = (appId: string, input: FunnelInput, r: Range): FunnelStepResult[] => {
    const t = tally(namesOf(input), input.mode);
    run(appId, input, r, (_, apply) => apply(t));
    return t.rows();
  };

  /** The same funnel split by the platform or app version of the event each user entered with. */
  const funnelBreakdown = (appId: string, input: FunnelInput, r: Range, by: "platform" | "app_version") => {
    const names = namesOf(input);
    const segments = new Map<string, ReturnType<typeof tally>>();
    run(appId, input, r, (entry, apply) => {
      if (!entry) return;
      const value = entry[by] ?? "unknown";
      let t = segments.get(value);
      if (!t) segments.set(value, (t = tally(names, input.mode)));
      apply(t);
    });
    const sorted = [...segments.entries()].sort(([a, x], [b, y]) => y.entered - x.entered || a.localeCompare(b));
    return {
      by,
      segments: sorted.slice(0, BREAKDOWN_SEGMENTS).map(([value, t]) => ({ value, users: t.entered, steps: t.rows() })),
      /** Segments left out because only the largest are returned. */
      omitted: Math.max(sorted.length - BREAKDOWN_SEGMENTS, 0),
    };
  };

  /**
   * Session paths from (forward) or to (backward) an anchor event. Each sampled session counts once, from the first
   * event that matches the anchor and its filters. Up to `PATH_SESSION_CAP` most recent sessions are read.
   */
  const paths = (appId: string, input: PathsInput, r: Range) => {
    const kinds = input.kind === "all" ? ["track", "screen"] : [input.kind];
    const kindSql = kinds.map(() => "?").join(",");
    const candidates = `SELECT session_id FROM events
       WHERE app_id = ? AND kind IN (${kindSql}) AND name = ? AND ts BETWEEN ? AND ? AND session_id IS NOT NULL
       GROUP BY session_id ORDER BY MAX(ts) DESC LIMIT ${PATH_SESSION_CAP + 1}`;
    const ids = (db.prepare(candidates).all(appId, ...kinds, input.event, r.from, r.to) as { session_id: string }[]).map(
      (x) => x.session_id,
    );
    const sampled = ids.length > PATH_SESSION_CAP;
    const sessionIds = ids.slice(0, PATH_SESSION_CAP);

    type Trie = { count: number; children: Map<string, Trie> };
    const node = (): Trie => ({ count: 0, children: new Map() });
    const root = node();
    const END = "\u0000end";
    const filters = input.where;

    const walk = (events: { name: string; ts: number; props: string | null }[]) => {
      const at = events.findIndex(
        (e) =>
          e.name === input.event &&
          e.ts >= r.from &&
          e.ts <= r.to &&
          (filters.length === 0 || filters.every((f) => matchesFilter(parse(e.props) as Props, f))),
      );
      if (at < 0) return;
      root.count++;
      const seq = input.direction === "forward" ? events.slice(at + 1) : events.slice(0, at).reverse();
      let cursor = root;
      let previous = input.event;
      let depth = 0;
      for (const e of seq) {
        if (depth >= input.depth) return;
        if (input.collapseRepeats && e.name === previous) continue;
        previous = e.name;
        const next = cursor.children.get(e.name) ?? node();
        cursor.children.set(e.name, next);
        next.count++;
        cursor = next;
        depth++;
      }
      if (depth < input.depth) {
        const end = cursor.children.get(END) ?? node();
        cursor.children.set(END, end);
        end.count++;
      }
    };

    // Read sessions in chunks to stay under SQLite's bound-parameter limit.
    const CHUNK = 500;
    for (let i = 0; i < sessionIds.length; i += CHUNK) {
      const chunk = sessionIds.slice(i, i + CHUNK);
      const rows = db
        .prepare(
          `SELECT session_id, name, ts, ${filters.length > 0 ? "props" : "NULL props"} FROM events
           WHERE app_id = ? AND session_id IN (${chunk.map(() => "?").join(",")}) AND kind IN (${kindSql})
           ORDER BY session_id, ts, received_at, rowid`,
        )
        .iterate(appId, ...chunk, ...kinds) as Iterable<{ session_id: string; name: string; ts: number; props: string | null }>;
      let current: string | null = null;
      let events: { name: string; ts: number; props: string | null }[] = [];
      for (const row of rows) {
        if (row.session_id !== current) {
          if (current !== null) walk(events);
          current = row.session_id;
          events = [];
        }
        if (events.length < PATH_EVENTS_PER_SESSION) events.push(row);
      }
      if (current !== null) walk(events);
    }

    // Flatten the trie breadth-first, keeping the largest branches of every node.
    const nodes: PathNode[] = [
      { id: 0, parent: null, depth: 0, type: "event", name: input.event, sessions: root.count, share: root.count > 0 ? 1 : null },
    ];
    const queue: { trie: Trie; id: number; depth: number }[] = [{ trie: root, id: 0, depth: 0 }];
    while (queue.length > 0) {
      const { trie, id, depth } = queue.shift() as { trie: Trie; id: number; depth: number };
      // Largest first; on ties real events before the end marker, then by name, so results are stable.
      const children = [...trie.children.entries()].sort(
        ([a, x], [b, y]) => y.count - x.count || Number(a === END) - Number(b === END) || a.localeCompare(b),
      );
      const kept = children.slice(0, input.branches);
      const rest = children.slice(input.branches).reduce((s, [, c]) => s + c.count, 0);
      for (const [name, child] of kept) {
        const n: PathNode = {
          id: nodes.length,
          parent: id,
          depth: depth + 1,
          type: name === END ? "end" : "event",
          name: name === END ? null : name,
          sessions: child.count,
          share: ratio(child.count, root.count),
        };
        nodes.push(n);
        if (name !== END) queue.push({ trie: child, id: n.id, depth: depth + 1 });
      }
      if (rest > 0)
        nodes.push({
          id: nodes.length,
          parent: id,
          depth: depth + 1,
          type: "other",
          name: null,
          sessions: rest,
          share: ratio(rest, root.count),
        });
    }
    return { event: input.event, direction: input.direction, depth: input.depth, sessions: root.count, sampled, nodes };
  };

  return { funnel, funnelBreakdown, paths };
};
