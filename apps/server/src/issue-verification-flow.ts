// The flow of an issue: what people reach before it happens. Only who reaches it could have the error.
//
// Pulso looks at the steps of the sessions with the error, and takes the screen that came before nearly all of them, or
// else the event. A step that only exists because of the error, such as an event that the app sends when it fails, would
// go away with it and leave nobody to measure. That is why screens go first, and why people can choose another one.
import { isAutocaptureEvent } from "./autocapture.ts";
import type { DB } from "./db.ts";
import { FLOW_PROBLEMS, type Flow } from "./issue-verification-schemas.ts";
import { type Identity, IDENTITY } from "./issue-verification-code.ts";

export type FlowProblem = (typeof FLOW_PROBLEMS)[number];

/** The errors whose steps are read, the latest ones. */
const SAMPLE = 200;
/** Fewest people among them. The steps of one or two say more about them than about the error. */
export const MIN_FLOW_PEOPLE = 5;

export type ExposureRow = Identity & { user_key: string; ts: number };

export const createFlows = (db: DB) => {
  const samples = db.prepare(
    `SELECT session_id, user_key, ts FROM errors WHERE issue_id = ? AND platform = ? AND ts BETWEEN ? AND ?
       AND session_id IS NOT NULL AND user_key IS NOT NULL ORDER BY ts DESC LIMIT ${SAMPLE}`,
  );
  const steps = db.prepare(
    `SELECT kind, name, MAX(ts) ts FROM events WHERE app_id = ? AND session_id = ? AND ts <= ? AND kind IN ('screen', 'track')
     GROUP BY kind, name`,
  );

  /** The closest step that came before at least `coverage` of the errors. */
  const find = (
    appId: string,
    issueId: string,
    platform: string,
    { from, to, coverage }: { from: number; to: number; coverage: number },
  ): { flow: Flow } | { problem: FlowProblem } => {
    const errors = samples.all(issueId, platform, from, to) as { session_id: string; user_key: string; ts: number }[];
    const read = errors
      .map((e) => ({
        user: e.user_key,
        before: steps.all(appId, e.session_id, e.ts) as { kind: string; name: string; ts: number }[],
      }))
      .filter(({ before }) => before.length > 0);
    if (new Set(read.map((x) => x.user)).size < MIN_FLOW_PEOPLE)
      return { problem: errors.length === 0 ? "errors_without_person" : "few_errors" };
    for (const [stored, kind] of [
      ["screen", "screen"],
      ["track", "event"],
    ] as const) {
      const found = new Map<string, { before: number; closest: number }>();
      for (const { before } of read) {
        const own = before.filter((x) => x.kind === stored && !isAutocaptureEvent(x.name));
        const last = Math.max(...own.map((x) => x.ts));
        for (const { name, ts } of own) {
          const step = found.get(name) ?? { before: 0, closest: 0 };
          step.before++;
          if (ts === last) step.closest++;
          found.set(name, step);
        }
      }
      const best = [...found]
        .filter(([, x]) => x.before >= read.length * coverage)
        .sort(([a, x], [b, y]) => y.closest - x.closest || y.before - x.before || (a < b ? -1 : 1))[0];
      if (best) return { flow: { kind, name: best[0] } };
    }
    return { problem: "nothing_in_common" };
  };

  const columns = `user_key, ${IDENTITY}`;
  const ofEvents = db.prepare(
    `SELECT ts, ${columns} FROM events WHERE app_id = ? AND kind = ? AND name = ? AND ts BETWEEN ? AND ? AND platform = ?
       AND user_key IS NOT NULL ORDER BY ts`,
  );
  const ofPerf = db.prepare(
    `SELECT ts, ${columns} FROM perf WHERE app_id = ? AND name = ? AND ts BETWEEN ? AND ? AND platform = ?
       AND user_key IS NOT NULL ORDER BY ts`,
  );
  const ofSessions = db.prepare(
    `SELECT started_at ts, ${columns} FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ? AND platform = ?
       AND user_key IS NOT NULL ORDER BY started_at`,
  );
  /** Who reached the flow, or who used the app without one, from the oldest to the latest. */
  const exposures = (appId: string, platform: string, flow: Flow | null, from: number, to: number) => {
    if (flow === null) return ofSessions.iterate(appId, from, to, platform) as Iterable<ExposureRow>;
    if (flow.kind === "operation") return ofPerf.iterate(appId, flow.name, from, to, platform) as Iterable<ExposureRow>;
    const kind = flow.kind === "screen" ? "screen" : "track";
    return ofEvents.iterate(appId, kind, flow.name, from, to, platform) as Iterable<ExposureRow>;
  };

  return { find, exposures };
};
export type Flows = ReturnType<typeof createFlows>;
