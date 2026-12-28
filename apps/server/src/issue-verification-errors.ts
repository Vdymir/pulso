// The errors of an issue on one platform, one for each person, day and code.
import type { DB } from "./db.ts";
import { type Identity, IDENTITY } from "./issue-verification-code.ts";
import { DAY } from "./util.ts";

export type Side = "before" | "withFix" | "meanwhile";
export interface ErrorGroup extends Identity {
  user: string | null;
  /** The kind of device, only when nobody knows whose report it is. */
  device: string | null;
  /** The first and the last one of the day. */
  ts: number;
  last: number;
  n: number;
}
/** `side` is null for the code that nobody can place. */
export type ErrorRow = ErrorGroup & { side: Side | null };

export const createIssueErrors = (db: DB) => {
  // Before protocol 1.7.0 the update and the build were only in the tags.
  const columns = IDENTITY.replace("update_id", "COALESCE(update_id, json_extract(tags, '$.updateId')) update_id").replace(
    "build_number",
    "COALESCE(build_number, json_extract(tags, '$.build')) build_number",
  );
  const groups = db.prepare(
    `SELECT ${IDENTITY}, user, device, MIN(ts) ts, MAX(ts) last, COUNT(*) n FROM (
       SELECT ${columns}, user_key user, CASE WHEN user_key IS NULL THEN device END device, ts
       FROM errors WHERE issue_id = ? AND platform = ? AND ts >= ?)
     GROUP BY ts / ${DAY}, user, device, ${IDENTITY} ORDER BY MIN(ts)`,
  );
  const platforms = db.prepare(
    "SELECT platform, COUNT(*) n FROM errors WHERE issue_id = ? AND ts >= ? GROUP BY platform ORDER BY n DESC, platform",
  );
  return {
    groups: (issueId: string, platform: string, from: number) => groups.all(issueId, platform, from) as unknown as ErrorGroup[],
    platforms: (issueId: string, from: number) => platforms.all(issueId, from) as { platform: string | null; n: number }[],
  };
};
