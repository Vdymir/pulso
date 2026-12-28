// A few occurrences that stand for all the ones of an issue, so that nobody has to read each of them. It cleans them
// like the diagnostic package, which describes any of them in full.
import { type DB, parse, snapshot } from "./db.ts";
import { createKeptSince, DEVICE_KEYS, type ErrorRow, NOTICE } from "./issue-diagnostic.ts";
import { createCleaner, personOf } from "./issue-diagnostic-privacy.ts";
import { declaredBy, describeDeclared } from "./issue-diagnostic-release.ts";
import { DIAGNOSTIC_KEEP_DAYS } from "./issue-diagnostic-schemas.ts";
import {
  type IssueOccurrences,
  OCCURRENCES_FORMAT,
  OCCURRENCES_MAX_BYTES,
  OCCURRENCES_VERSION,
} from "./issue-occurrences-schemas.ts";
import { reader } from "./metrics-base.ts";
import type { Privacy } from "./privacy.ts";
import { DAY } from "./util.ts";

type StoredError = ErrorRow & { ota: string | null };
type Occurrence = IssueOccurrences["facts"]["occurrences"][number];

const UPDATE = "COALESCE(update_id, json_extract(tags, '$.updateId'))";
/** Unary + keeps SQLite on the index of the issue instead of the one of the whole app. */
const KEPT = "+app_id = ? AND issue_id = ? AND ts >= ?";
const ALIKE = `platform IS ? AND app_version IS ? AND ${UPDATE} IS ? AND fatal = ?`;

export const createIssueOccurrences = (db: DB, { privacy, now }: { privacy: Privacy; now: () => number }) => {
  const { all, get } = reader(db);
  const keptSince = createKeptSince(privacy, now);

  /** The latest one, then the oldest and the latest of each group, the largest group first. Null without such an issue. */
  const list = (appId: string, issueId: string, limit: number): IssueOccurrences | null =>
    snapshot(db, () => {
      const issue = get("SELECT * FROM issues WHERE app_id = ? AND id = ?", appId, issueId);
      if (issue.id === undefined) return null;
      const since = keptSince(appId);
      const kept = [appId, issueId, since.errors] as const;

      const chosen = new Map<string, { row: StoredError; chosenAs: Occurrence["chosenAs"] }>();
      const choose = (row: StoredError | undefined, why: Occurrence["chosenAs"][number]) => {
        if (!row) return;
        const known = chosen.get(row.id);
        if (known) known.chosenAs.push(why);
        else if (chosen.size < limit) chosen.set(row.id, { row, chosenAs: [why] });
      };
      const first = (order: "ASC" | "DESC", where = "", ...args: (string | number)[]) =>
        all(
          `SELECT *, ${UPDATE} ota FROM errors WHERE ${KEPT} ${where} ORDER BY ts ${order}, rowid ${order} LIMIT 1`,
          ...kept,
          ...args,
        )[0] as StoredError | undefined;

      const groups = all(
        `SELECT platform, app_version, ${UPDATE} ota, fatal, COUNT(*) events, COUNT(*) OVER () total
         FROM errors WHERE ${KEPT} GROUP BY platform, app_version, ota, fatal
         ORDER BY events DESC, MAX(ts) DESC LIMIT ?`,
        ...kept,
        limit,
      );
      choose(first("DESC"), "latest");
      choose(first("ASC"), "oldest_kept");
      for (const g of groups)
        choose(first("DESC", `AND ${ALIKE}`, ...([g.platform, g.app_version, g.ota, g.fatal] as string[])), "group");

      const rows = [...chosen.values()];
      // Someone in one occurrence may be named in the text of another.
      const people = rows.flatMap(({ row }) => personOf(db, appId, row.user_key, row.session_id));
      const clean = createCleaner({ extraKeys: privacy.settings(appId).scrubKeys, person: people });

      const occurrences = rows.map(({ row, chosenAs }): Occurrence => {
        const tags = parse<Record<string, unknown>>(row.tags) ?? {};
        const release = describeDeclared(declaredBy(row, tags), clean);
        const group = get(
          `SELECT COUNT(*) events, COUNT(DISTINCT user_key) users, MIN(ts) first, MAX(ts) last FROM errors WHERE ${KEPT} AND ${ALIKE}`,
          ...kept,
          ...([row.platform, row.app_version, row.ota, row.fatal] as string[]),
        );
        return {
          id: clean.identifier(row.id, 100) ?? "",
          at: row.ts,
          type: clean.text(row.type, 200),
          message: clean.text(row.message, 500),
          fatal: row.fatal === 1,
          handled: row.handled === 1,
          mechanism: clean.text(tags.mechanism, 80) || null,
          chosenAs,
          group: {
            platform: release.platform,
            appVersion: release.appVersion,
            updateId: release.updateId,
            fatal: row.fatal === 1,
            events: Number(group.events),
            users: Number(group.users),
            firstSeen: Number(group.first),
            lastSeen: Number(group.last),
          },
          inSession: row.session_id !== null,
          device: clean.pick(parse(row.device), DEVICE_KEYS).kept,
          release,
        };
      });

      const generatedAt = now();
      const expires = since.errorsDays === null ? [] : occurrences.map((o) => o.at + since.errorsDays! * DAY);
      const answer: IssueOccurrences = {
        format: OCCURRENCES_FORMAT,
        version: OCCURRENCES_VERSION,
        generatedAt,
        app: { id: appId },
        trust: { telemetry: "untrusted", paths: ["/facts"], notice: NOTICE.replace("/facts and /inferences", "/facts") },
        facts: {
          issue: {
            id: String(issue.id),
            fingerprint: String(issue.fingerprint),
            type: clean.text(issue.type, 200),
            status: issue.status as IssueOccurrences["facts"]["issue"]["status"],
          },
          keptEvents: Number(get(`SELECT COUNT(*) n FROM errors WHERE ${KEPT}`, ...kept).n),
          groups: Number(groups[0]?.total ?? 0),
          occurrences,
        },
        handling: {
          deleteAfter: Math.min(generatedAt + DIAGNOSTIC_KEEP_DAYS * DAY, ...expires),
          maxBytes: OCCURRENCES_MAX_BYTES,
          truncated: [],
        },
      };
      while (occurrences.length > 1 && Buffer.byteLength(JSON.stringify(answer)) > OCCURRENCES_MAX_BYTES - 100) {
        occurrences.pop();
        answer.handling.truncated = ["/facts/occurrences"];
      }
      return answer;
    });

  return { list };
};
