// New issues that may be the same one with another name. A fix changes the code, and with it the message, the function or
// the bundle that Pulso groups errors by. So an issue that goes away while another one like it appears is not fixed.
import type { DB } from "./db.ts";
import { normalizeMessage } from "./fingerprint.ts";
import type { Cleaner } from "./issue-diagnostic-privacy.ts";
import { type Identity, IDENTITY } from "./issue-verification-code.ts";
import type { Successor } from "./issue-verification-schemas.ts";
import { DAY } from "./util.ts";

type IssueRow = { id: string; type: string; message: string; culprit: string | null; first_seen: number };
/** The code of one platform, since code with the fix was seen there. */
export interface FixedPlatform {
  firstSeen: number;
  hasFix: (x: Identity) => boolean;
  /** Whether it is known to be without the fix. */
  isOther: (x: Identity) => boolean;
}

/** The file of a frame, when it names a source file. In a bundle every function shares one. */
const fileOf = (culprit: string) => /([\w./-]+\.(?:tsx?|jsx|kt|java|swift|dart))\)?$/.exec(culprit)?.[1] ?? null;
/** Offsets of native frames change with each build, so they say nothing. */
const isOffset = (culprit: string) => / \+ 0x[0-9a-f]+$/.test(culprit);
const samePlace = (a: string | null, b: string | null) => {
  if (a === null || b === null || isOffset(a) || isOffset(b)) return false;
  const file = fileOf(a);
  return a === b || (file !== null && file === fileOf(b));
};

const matchesOf = (issue: IssueRow, other: IssueRow) => {
  const matches: Successor["matches"] = [];
  if (issue.type === other.type) matches.push("type");
  if (issue.message !== "" && normalizeMessage(issue.message) === normalizeMessage(other.message)) matches.push("message");
  if (samePlace(issue.culprit, other.culprit)) matches.push("location");
  return matches;
};

export const createSuccessors = (db: DB) => {
  const newer = db.prepare(
    "SELECT id, type, message, culprit, first_seen FROM issues WHERE app_id = ? AND id <> ? AND first_seen >= ?",
  );
  const code = db.prepare(
    `SELECT platform, ${IDENTITY}, COUNT(*) n, MIN(ts) first FROM errors WHERE issue_id = ? AND platform IS NOT NULL
     GROUP BY platform, ${IDENTITY}`,
  );

  /** The most alike first. One that also happens in the code from before is another problem. */
  const find = (
    appId: string,
    issue: IssueRow,
    platforms: ReadonlyMap<string, FixedPlatform>,
    dismissed: readonly string[],
    clean: Cleaner,
  ): Successor[] => {
    if (platforms.size === 0) return [];
    // A clock that is behind can date a new issue before the fix.
    const since = Math.min(...[...platforms.values()].map((p) => p.firstSeen)) - DAY;
    const found: Successor[] = [];
    for (const other of newer.all(appId, issue.id, since) as unknown as IssueRow[]) {
      const matches = matchesOf(issue, other);
      if (matches.length === 0) continue;
      const on = new Set<string>();
      let errors = 0;
      let isOlder = false;
      for (const row of code.all(other.id) as unknown as (Identity & { platform: string; n: number; first: number })[]) {
        const platform = platforms.get(row.platform);
        if (!platform) continue;
        if (platform.hasFix(row)) {
          on.add(row.platform);
          errors += row.n;
        } else if (platform.isOther(row) && row.first < platform.firstSeen) isOlder = true;
      }
      if (errors === 0 || isOlder) continue;
      found.push({
        issueId: other.id,
        type: clean.text(other.type, 200),
        message: clean.text(other.message, 500),
        culprit: other.culprit === null ? null : clean.text(other.culprit, 200),
        matches,
        platforms: [...on].sort(),
        firstSeen: other.first_seen,
        errors,
        dismissed: dismissed.includes(other.id),
      });
    }
    return found.sort(
      (a, b) => Number(a.dismissed) - Number(b.dismissed) || b.matches.length - a.matches.length || b.errors - a.errors,
    );
  };
  return { find };
};
