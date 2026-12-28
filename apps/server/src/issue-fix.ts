// The attempts to fix an issue: what clients reported about each one, and what the release registry says of it. Nothing
// here changes the issue, runs code or opens a URL. The registry is compared on every read, so what CI registers later
// counts without writing again.
import { Data } from "effect";
import { type DB, parse, tx } from "./db.ts";
import { FACTS, type FactName, FIX_LIMIT, type IssueFixAttempt, type IssueFixInput } from "./issue-fix-schemas.ts";

/** Why an attempt cannot be saved, as the API answers it. */
export class FixProblem extends Data.TaggedError("FixProblem")<{
  readonly error: string;
  /** The facts that already have another value. */
  readonly conflicts?: FactName[];
  /** The revision to read before replacing them. */
  readonly revision?: number;
}> {}

type Row = { id: string; revision: number; facts: string; created_at: number; updated_at: number };
type Reported = IssueFixAttempt["reported"];
type Facts = Partial<{ [K in FactName]: NonNullable<Reported[K]> }>;

const LISTS: readonly FactName[] = ["declaredReleases", "declaredDeployments"];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (ids: readonly string[]) => [...new Set(ids)].sort();

const compare = (...pairs: [string | undefined, string | undefined][]) => {
  if (pairs.some(([a, b]) => a !== undefined && b !== undefined && a !== b)) return "other_commit";
  return pairs.every(([a, b]) => a !== undefined && b !== undefined) ? "same_commit" : "unknown";
};

export const createIssueFixes = (db: DB, now: () => number) => {
  const issueRow = db.prepare("SELECT 1 FROM issues WHERE app_id = ? AND id = ?");
  const rows = db.prepare("SELECT * FROM issue_fixes WHERE app_id = ? AND issue_id = ? ORDER BY seq DESC");
  const oneRow = db.prepare("SELECT * FROM issue_fixes WHERE app_id = ? AND issue_id = ? AND id = ?");
  const isRegistered = db.prepare("SELECT 1 FROM releases WHERE app_id = ? AND commit_sha = ? LIMIT 1");
  const releaseRows = db.prepare(
    `SELECT id, commit_sha, created_at FROM releases WHERE app_id = ?1
       AND (commit_sha = ?2 OR id IN (SELECT value FROM json_each(?3))) ORDER BY seq DESC LIMIT ${FIX_LIMIT + 1}`,
  );
  const deploymentRows = db.prepare(
    `SELECT d.id, d.release_id, d.environment, d.created_at, r.commit_sha,
       (SELECT json_group_array(t.platform ORDER BY t.platform) FROM deployment_targets t WHERE t.app_id = d.app_id AND t.deployment_id = d.id) platforms
     FROM deployments d JOIN releases r ON r.app_id = d.app_id AND r.id = d.release_id
     WHERE d.app_id = ?1 AND (d.id IN (SELECT value FROM json_each(?4)) OR d.release_id IN (
       SELECT id FROM releases WHERE app_id = ?1 AND commit_sha = ?2 UNION SELECT value FROM json_each(?3)))
     ORDER BY d.seq DESC LIMIT ${FIX_LIMIT + 1}`,
  );
  const releaseExists = db.prepare("SELECT 1 FROM releases WHERE app_id = ? AND id = ?");
  const deploymentExists = db.prepare("SELECT 1 FROM deployments WHERE app_id = ? AND id = ?");

  /**
   * Only an exact commit or somebody's declaration links a release to the fix. A SHA is the same code in every clone, so
   * the repository is not compared. A later version or date proves nothing: Pulso does not know the history of the code.
   */
  const containing = (appId: string, facts: Facts): IssueFixAttempt["contains"] => {
    const commit = facts.fixCommit?.value ?? null;
    const [releases, deployments] = [facts.declaredReleases?.value ?? [], facts.declaredDeployments?.value ?? []];
    const basisOf = (sha: string) => (sha === commit ? ("commit" as const) : ("declared" as const));
    type Found = { id: string; commit_sha: string; created_at: number };
    const foundReleases = releaseRows.all(appId, commit, JSON.stringify(releases)) as Found[];
    const foundDeployments = deploymentRows.all(
      appId,
      commit,
      JSON.stringify(releases),
      JSON.stringify(deployments),
    ) as (Found & { release_id: string; environment: string; platforms: string })[];
    const unknown = { basis: "declared", registered: false, commitSha: null, registeredAt: null } as const;
    const isMissing = (exists: typeof releaseExists) => (id: string) => !exists.get(appId, id);
    return {
      releases: [
        ...foundReleases.slice(0, FIX_LIMIT).map((r) => ({
          releaseId: r.id,
          basis: basisOf(r.commit_sha),
          registered: true,
          commitSha: r.commit_sha,
          registeredAt: r.created_at,
        })),
        ...releases.filter(isMissing(releaseExists)).map((releaseId) => ({ releaseId, ...unknown })),
      ],
      deployments: [
        ...foundDeployments.slice(0, FIX_LIMIT).map((d) => ({
          deploymentId: d.id,
          basis: basisOf(d.commit_sha),
          registered: true,
          commitSha: d.commit_sha,
          releaseId: d.release_id,
          environment: d.environment,
          platforms: parse<string[]>(d.platforms) ?? [],
          registeredAt: d.created_at,
        })),
        ...deployments
          .filter(isMissing(deploymentExists))
          .map((deploymentId) => ({ deploymentId, ...unknown, releaseId: null, environment: null, platforms: [] })),
      ],
      more: foundReleases.length > FIX_LIMIT || foundDeployments.length > FIX_LIMIT,
    };
  };

  const factsOf = (row: Row) => parse<Facts>(row.facts) ?? {};

  const describe = (appId: string, row: Row): IssueFixAttempt => {
    const facts = factsOf(row);
    const { reproduction, regression, ci } = facts;
    const [affected, fix] = [facts.affectedCommit?.value, facts.fixCommit?.value];
    const stateOf = (sha: string | undefined) => {
      if (sha === undefined) return "unknown";
      return isRegistered.get(appId, sha) ? "registered" : "unregistered";
    };
    return {
      fixId: row.id,
      revision: row.revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      reported: Object.fromEntries(FACTS.map((name) => [name, facts[name] ?? null])) as Reported,
      checked: {
        affectedCommit: stateOf(affected),
        fixCommit: stateOf(fix),
        reproduction: compare([reproduction?.value.commitSha, affected]),
        regression: compare([regression?.value.affectedCommit, affected], [regression?.value.fixedCommit, fix]),
        ci: compare([ci?.value.commitSha, fix]),
      },
      contains: containing(appId, facts),
    };
  };

  /** The attempts of an issue, the newest first, or null when the app has no such issue. */
  const list = (appId: string, issueId: string) =>
    issueRow.get(appId, issueId)
      ? { issueId, fixes: (rows.all(appId, issueId) as Row[]).map((row) => describe(appId, row)) }
      : null;

  const get = (appId: string, issueId: string, id: string) => {
    const row = oneRow.get(appId, issueId, id) as Row | undefined;
    return row ? describe(appId, row) : null;
  };

  /**
   * Saves what a request says about an attempt, and creates the attempt when it is new. Without `revision` it only adds
   * what nobody reported yet. Replacing a value takes the current revision, so nobody overwrites what they did not see.
   */
  const report = (appId: string, issueId: string, id: string, { revision, ...input }: IssueFixInput) => {
    const save = () => {
      if (!issueRow.get(appId, issueId)) return null;
      const row = oneRow.get(appId, issueId, id) as Row | undefined;
      const facts = row ? factsOf(row) : {};
      const at = now();
      const next: Partial<Record<FactName, { value: unknown; reportedAt: number }>> = { ...facts };
      const changed: FactName[] = [];
      const replaced: FactName[] = [];
      for (const name of FACTS) {
        let value: unknown = input[name];
        if (value === undefined) continue;
        const before = facts[name]?.value;
        const isList = LISTS.includes(name);
        if (isList) value = sorted([...(revision === undefined ? ((before as string[]) ?? []) : []), ...(value as string[])]);
        if (same(value, before)) continue;
        changed.push(name);
        if (before !== undefined && !(isList && revision === undefined)) replaced.push(name);
        next[name] = { value, reportedAt: at };
      }
      // Also with an old revision: repeating a request that was already saved is not a conflict.
      if (row && changed.length === 0) return { fix: describe(appId, row), created: false, changed, replaced };

      if (revision !== undefined && revision !== row?.revision)
        throw new FixProblem(
          row
            ? { error: `The attempt changed: read it again, it is at revision ${row.revision}`, revision: row.revision }
            : { error: "There is no such attempt to replace. Send it without revision" },
        );
      if (row && revision === undefined && replaced.length > 0)
        throw new FixProblem({
          error: `Already reported with another value: ${replaced.join(", ")}. To replace it, read the attempt and send its revision (${row.revision})`,
          conflicts: replaced,
          revision: row.revision,
        });
      if (LISTS.some((name) => ((next[name]?.value as string[] | undefined) ?? []).length > FIX_LIMIT))
        throw new FixProblem({ error: `An attempt takes up to ${FIX_LIMIT} releases and ${FIX_LIMIT} deployments` });
      if (next.fixCommit && next.fixCommit.value === next.affectedCommit?.value)
        throw new FixProblem({ error: "The fix commit is the affected one", conflicts: ["fixCommit"] });

      const text = JSON.stringify(next);
      if (row)
        db.prepare(
          "UPDATE issue_fixes SET facts = ?, revision = revision + 1, updated_at = ? WHERE app_id = ? AND issue_id = ? AND id = ?",
        ).run(text, at, appId, issueId, id);
      else {
        if (rows.all(appId, issueId).length >= FIX_LIMIT)
          throw new FixProblem({ error: `An issue takes up to ${FIX_LIMIT} attempts` });
        db.prepare(
          "INSERT INTO issue_fixes (app_id, issue_id, id, revision, facts, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
        ).run(appId, issueId, id, text, at, at);
      }
      return { fix: get(appId, issueId, id)!, created: !row, changed, replaced };
    };
    try {
      return tx(db, save);
    } catch (error) {
      if (error instanceof FixProblem) return error;
      throw error;
    }
  };

  /** Deletes an attempt recorded by mistake, and answers with what it said. */
  const remove = (appId: string, issueId: string, id: string) => {
    const removed = get(appId, issueId, id);
    if (removed) db.prepare("DELETE FROM issue_fixes WHERE app_id = ? AND issue_id = ? AND id = ?").run(appId, issueId, id);
    return removed;
  };

  return { list, report, remove };
};
