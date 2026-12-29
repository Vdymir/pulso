// Searches the logs of the backends. It runs in the query workers.
//
// There is no index of words: it would take as much as the logs, and a search with filters would still have to read them.
// Instead a search reads the newest logs of the period, a slice at a time, until it fills a page. When it has read as many as
// one answer may, it says how far it got and where to go on.
import { levelOf, firstOf, LOG_LIMITS } from "./backend-log-levels.ts";
import type { BackendLogGroupQuery, BackendLogGroups, BackendLogList, BackendLogQuery } from "./backend-log-schemas.ts";
import { BACKEND_LIMITS } from "./backend-trace-schemas.ts";
import { type DB, snapshot } from "./db.ts";
import { DAY } from "./util.ts";

type Source = { id: number; environment: string; service: string };
/** A place in the order of the logs, the newest first. The id tells apart those of the same moment. */
type Place = readonly [us: number, id: number];
/** Where logs are read from, in their order: a service, or a trace. */
interface Lane {
  readonly where: string;
  readonly args: readonly (number | Uint8Array | string)[];
}
type Arg = number | string | Uint8Array;
type LogRow = {
  id: number;
  source_id: number;
  group_id: number;
  time_us: number;
  time_from: number;
  severity: number;
  trace_id: Uint8Array | null;
  span_id: Uint8Array | null;
  version: string | null;
  text: string | null;
  group_text: string;
  logger: string;
  event: string;
  error_type: string;
};
const hex = (id: Uint8Array | null) => id && Buffer.from(id).toString("hex");
const isAfter = ([us, id]: Place, [otherUs, otherId]: Place) => us > otherUs || (us === otherUs && id > otherId);
const TIME_SOURCES = ["log", "observed", "received"] as const;
/** The first slice, which is enough for most pages, and the largest one. */
const [FIRST_SLICE, LAST_SLICE] = [2_000, 50_000];

/** Nothing that a person writes is a pattern: `%`, `_` and `\` are themselves. */
const containing = (word: string) => `%${word.replace(/[\\%_]/g, "\\$&")}%`;
const wordsOf = (text: string | undefined) => (text === undefined ? [] : text.split(/\s+/).map(containing));

export const createBackendLogReport = (
  db: DB,
  { days, now, elapsed = () => performance.now() }: { days: number; now: () => number; elapsed?: () => number },
) => {
  const sourcesOf = (appId: string, { environment, service }: BackendLogGroupQuery = {}) =>
    (
      db.prepare("SELECT id, environment, service FROM backend_log_sources WHERE app_id = ? ORDER BY id").all(appId) as Source[]
    ).filter((s) => (environment ?? s.environment) === s.environment && (service ?? s.service) === s.service);

  /** The last day by default, or all that is kept of one trace. Without an end there is none, because clocks may be ahead. */
  const periodOf = ({ from, to }: BackendLogGroupQuery, whole = false) => {
    const end = to ?? now() + BACKEND_LIMITS.aheadMs;
    const oldest = now() - days * DAY;
    return { from: Math.max(from ?? (whole ? oldest : Math.min(end, now()) - DAY), oldest), to: end };
  };

  /**
   * How far down to read `most` logs before a place, the same place for every lane. A lane that ends before its part leaves
   * the rest of it to the others, so a quiet service does not make the search of a noisy one shorter. Null is to the end.
   */
  const floorOf = (lanes: readonly Lane[], upper: Place, fromUs: number, most: number): { floor: Place | null; read: number } => {
    const range = "(time_us, id) < (?, ?) AND time_us >= ?";
    let open = lanes.map((lane) => ({ lane, count: 0 }));
    let [left, read] = [most, 0];
    for (;;) {
      const part = Math.max(1, Math.floor(left / Math.max(open.length, 1)));
      const longer: typeof open = [];
      let floor: Place | null = null;
      let ended = 0;
      for (const { lane } of open) {
        const args = [...lane.args, ...upper, fromUs];
        const last = db
          .prepare(
            `SELECT time_us, id FROM backend_logs WHERE ${lane.where} AND ${range} ORDER BY time_us DESC, id DESC LIMIT 1 OFFSET ?`,
          )
          .get(...args, part - 1) as { time_us: number; id: number } | undefined;
        if (last) {
          longer.push({ lane, count: part });
          const place: Place = [last.time_us, last.id];
          if (!floor || isAfter(place, floor)) floor = place;
        } else
          ended += (
            db.prepare(`SELECT COUNT(*) n FROM backend_logs WHERE ${lane.where} AND ${range}`).get(...args) as { n: number }
          ).n;
      }
      read += ended;
      left -= ended;
      // Again only when what some left makes the part of the others clearly larger.
      if (longer.length === 0 || longer.length === open.length || left / longer.length < part * 1.5)
        return { floor, read: read + longer.length * part };
      open = longer;
    }
  };

  const filtersOf = ({ level, text, group }: Partial<BackendLogQuery>): { sql: string; args: Arg[] } => {
    const words = wordsOf(text);
    return {
      sql: [
        ...(level === undefined ? [] : [`AND l.severity >= ${firstOf(level)}`]),
        ...(group === undefined ? [] : ["AND l.group_id = ?"]),
        ...words.map(
          () =>
            "AND COALESCE(l.text, g.text) || char(10) || g.logger || char(10) || g.event || char(10) || g.error_type LIKE ? ESCAPE '\\'",
        ),
      ].join(" "),
      args: [...(group === undefined ? [] : [Number(group)]), ...words],
    };
  };

  const search = (appId: string, query: BackendLogQuery): BackendLogList =>
    snapshot(db, () => {
      const started = elapsed();
      const byId = new Map(sourcesOf(appId, query).map((s) => [s.id, s]));
      const { from, to } = periodOf(query, query.trace !== undefined);
      const fromUs = from * 1_000;
      const lanes: Lane[] =
        query.trace === undefined
          ? [...byId.keys()].map((id) => ({ where: "source_id = ?", args: [id] }))
          : [
              {
                where: "trace_id = ? AND source_id IN (SELECT value FROM json_each(?))",
                args: [Buffer.from(query.trace, "hex"), JSON.stringify([...byId.keys()])],
              },
            ];
      const { sql, args } = filtersOf(query);
      const matching = lanes.map((lane) => ({
        lane,
        statement: db.prepare(
          `SELECT l.id, l.time_us FROM backend_logs l ${query.text === undefined ? "" : "CROSS JOIN backend_log_groups g ON g.id = l.group_id"}
           WHERE ${lane.where.replaceAll(/\b(trace_id|source_id)\b/g, "l.$1")} AND (l.time_us, l.id) < (?, ?) AND (l.time_us, l.id) >= (?, ?) ${sql}
           ORDER BY l.time_us DESC, l.id DESC LIMIT ?`,
        ),
      }));

      const cursor = query.cursor?.split(".").map(Number) as [number, number] | undefined;
      const end: Place = [to * 1_000 + 1_000, 0];
      let upper: Place = cursor && isAfter(end, cursor) ? cursor : end;
      const found: Place[] = [];
      let [read, slice, whole] = [0, FIRST_SLICE, lanes.length === 0];
      while (!whole && found.length <= query.limit) {
        if (read > 0 && (read >= LOG_LIMITS.scanned || elapsed() - started >= LOG_LIMITS.scanMs)) break;
        const part = floorOf(lanes, upper, fromUs, Math.min(slice, LOG_LIMITS.scanned - read));
        const floor = part.floor ?? [fromUs, 0];
        found.push(
          ...matching
            .flatMap(({ lane, statement }) =>
              (
                statement.all(...lane.args, ...upper, ...floor, ...args, query.limit + 1) as { id: number; time_us: number }[]
              ).map(({ id, time_us }): Place => [time_us, id]),
            )
            .sort((a, b) => (isAfter(a, b) ? -1 : 1))
            .slice(0, query.limit + 1 - found.length),
        );
        read += part.read;
        whole = part.floor === null;
        upper = floor;
        slice = Math.min(slice * 4, LAST_SLICE);
      }

      const page = found.slice(0, query.limit);
      const more = found.length > query.limit;
      const next = more ? page.at(-1)! : whole ? null : upper;
      const one = db.prepare(
        `SELECT l.*, g.text group_text, g.logger, g.event, g.error_type FROM backend_logs l
         JOIN backend_log_groups g ON g.id = l.group_id WHERE l.id = ?`,
      );
      return {
        from,
        to,
        searchedFrom: more || whole ? null : Math.floor(upper[0] / 1_000),
        next: next && next.join("."),
        logs: page.map(([, id]) => {
          const row = one.get(id) as LogRow;
          const { service, environment } = byId.get(row.source_id)!;
          const message = row.text ?? (row.group_text || null);
          return {
            id: String(id),
            at: Math.floor(row.time_us / 1_000),
            timeSource: TIME_SOURCES[row.time_from]!,
            service,
            environment,
            level: levelOf(row.severity),
            logger: row.logger || null,
            event: row.event || null,
            errorType: row.error_type || null,
            message,
            severity: row.severity,
            messageKind: message === null ? null : row.text === null ? ("template" as const) : ("message" as const),
            group: String(row.group_id),
            version: row.version,
            traceId: hex(row.trace_id),
            spanId: hex(row.span_id),
          };
        }),
      };
    });

  /** The most common messages. A search by text looks at what similar logs share, and not at the message of each one. */
  const groups = (appId: string, query: BackendLogGroupQuery): BackendLogGroups =>
    snapshot(db, () => {
      const sources = sourcesOf(appId, query);
      const { from, to } = periodOf(query);
      const upper: Place = [to * 1_000 + 1_000, 0];
      const lanes = sources.map(({ id }) => ({ where: "source_id = ?", args: [id] }));
      const { floor } = floorOf(lanes, upper, from * 1_000, LOG_LIMITS.scanned);
      const words = wordsOf(query.text);
      const count = db.prepare(
        `SELECT l.group_id id, COUNT(*) logs, MAX(l.severity) severity, MIN(l.time_us) first, MAX(l.time_us) last
         FROM backend_logs l WHERE l.source_id = ? AND l.time_us < ? AND (l.time_us, l.id) >= (?, ?)
         ${query.level === undefined ? "" : `AND l.severity >= ${firstOf(query.level)}`} GROUP BY l.group_id`,
      );
      const matches = db.prepare(
        `SELECT text, logger, event, error_type FROM backend_log_groups WHERE id = ? ${words
          .map(() => "AND text || char(10) || logger || char(10) || event || char(10) || error_type LIKE ? ESCAPE '\\'")
          .join(" ")}`,
      );
      type Count = { id: number; logs: number; severity: number; first: number; last: number };
      const all = sources
        .flatMap((source) =>
          (count.all(source.id, upper[0], ...(floor ?? [from * 1_000, 0])) as Count[]).map((c) => ({ ...c, source })),
        )
        .sort((a, b) => b.logs - a.logs || b.last - a.last || a.id - b.id);
      const shown: BackendLogGroups["groups"] = [];
      let omittedGroups = 0;
      for (const { source, ...c } of all) {
        if (words.length === 0 && shown.length >= LOG_LIMITS.shownGroups) {
          omittedGroups = all.length - shown.length;
          break;
        }
        const g = matches.get(c.id, ...words) as Pick<LogRow, "text" | "logger" | "event" | "error_type"> | undefined;
        if (!g) continue;
        if (shown.length >= LOG_LIMITS.shownGroups) {
          omittedGroups++;
          continue;
        }
        shown.push({
          group: String(c.id),
          service: source.service,
          environment: source.environment,
          level: levelOf(c.severity),
          logger: g.logger || null,
          event: g.event || null,
          errorType: g.error_type || null,
          message: g.text || null,
          logs: c.logs,
          firstAt: Math.floor(c.first / 1_000),
          lastAt: Math.floor(c.last / 1_000),
        });
      }
      return { from, to, onlyFrom: floor && Math.floor(floor[0] / 1_000), omittedGroups, groups: shown };
    });

  return { search, groups };
};
export type BackendLogReport = ReturnType<typeof createBackendLogReport>;
