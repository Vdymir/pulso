// What people corrected of the verification of a fix: the flow of each platform, and the issues that are not this one.
import { type DB, parse, tx } from "./db.ts";
import { FixProblem } from "./issue-fix.ts";
import type { IssueFixVerification, ReviewInput } from "./issue-verification-schemas.ts";

export type Review = IssueFixVerification["review"];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const createFixReviews = (db: DB, now: () => number) => {
  const row = db.prepare("SELECT revision, flows, dismissed FROM issue_fix_reviews WHERE issue_id = ? AND fix_id = ?");
  const attempt = db.prepare("SELECT 1 FROM issue_fixes WHERE app_id = ? AND issue_id = ? AND id = ?");
  const issue = db.prepare("SELECT 1 FROM issues WHERE app_id = ? AND id = ?");

  const get = (issueId: string, fixId: string): Review => {
    const found = row.get(issueId, fixId) as { revision: number; flows: string; dismissed: string } | undefined;
    return {
      revision: found?.revision ?? 0,
      flows: parse<Review["flows"]>(found?.flows) ?? [],
      dismissed: parse<string[]>(found?.dismissed) ?? [],
    };
  };

  /** Replaces the lists of the request for whoever read the current ones. Null without such an attempt. */
  const save = (appId: string, issueId: string, fixId: string, { revision, ...input }: ReviewInput) =>
    tx(db, () => {
      if (!attempt.get(appId, issueId, fixId)) return null;
      const before = get(issueId, fixId);
      const flows = (input.flows ?? before.flows).toSorted((a, b) => (a.platform < b.platform ? -1 : 1));
      const dismissed = [...new Set(input.dismissed ?? before.dismissed)].sort();
      // Also with an old revision: repeating a request that was already saved is not a conflict.
      if (same([flows, dismissed], [before.flows, before.dismissed])) return { review: before, changed: false };
      if (revision !== before.revision)
        return new FixProblem({
          error: `The review changed: read it again, it is at revision ${before.revision}`,
          revision: before.revision,
        });
      const strange = dismissed.find((id) => !before.dismissed.includes(id) && (id === issueId || !issue.get(appId, id)));
      if (strange !== undefined) return new FixProblem({ error: "dismissed: it takes other issues of this app" });
      db.prepare(
        `INSERT INTO issue_fix_reviews (issue_id, fix_id, revision, flows, dismissed, updated_at) VALUES (?, ?, 1, ?, ?, ?)
         ON CONFLICT (issue_id, fix_id) DO UPDATE SET revision = revision + 1, flows = excluded.flows,
           dismissed = excluded.dismissed, updated_at = excluded.updated_at`,
      ).run(issueId, fixId, JSON.stringify(flows), JSON.stringify(dismissed), now());
      return { review: get(issueId, fixId), changed: true };
    });

  return { get, save };
};
