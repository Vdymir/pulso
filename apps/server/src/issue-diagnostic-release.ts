// Which code an occurrence ran on, from what CI registered (protocol/release-registry.md). It never guesses: a commit
// is only a fact when every registered ID of the occurrence leads to it.
import type { DB } from "./db.ts";
import type { Cleaner } from "./issue-diagnostic-privacy.ts";
import type { DiagnosticFacts, IssueDiagnostic } from "./issue-diagnostic-schemas.ts";
import { reader, type Row } from "./metrics-base.ts";

type Release = { id: string; commit_sha: string; repository: string | null };
type Source = DiagnosticFacts["release"]["source"];

/** What an occurrence says it ran on, as it was stored. */
export interface Declared {
  platform: string | null;
  app_version: string | null;
  build_number: string | null;
  runtime_version: string | null;
  update_id: string | null;
  channel: string | null;
  release_id: string | null;
  deployment_id: string | null;
  environment: string | null;
}

export const EMPTY: Declared = {
  platform: null,
  app_version: null,
  build_number: null,
  runtime_version: null,
  update_id: null,
  channel: null,
  release_id: null,
  deployment_id: null,
  environment: null,
};

/** What a stored error says it ran on. Those from before protocol 1.7.0 only have the update and the build as tags. */
export const declaredBy = (error: Declared, tags: Record<string, unknown>): Declared => {
  const tag = (key: string) => (typeof tags[key] === "string" ? tags[key] : null);
  return { ...error, update_id: error.update_id ?? tag("updateId"), build_number: error.build_number ?? tag("build") };
};

export const describeDeclared = (d: Declared, clean: Cleaner) => ({
  platform: clean.identifier(d.platform),
  appVersion: clean.identifier(d.app_version),
  buildNumber: clean.identifier(d.build_number),
  runtimeVersion: clean.identifier(d.runtime_version),
  updateId: clean.identifier(d.update_id),
  channel: clean.identifier(d.channel),
  releaseId: clean.identifier(d.release_id),
  deploymentId: clean.identifier(d.deployment_id),
  environment: clean.identifier(d.environment),
});

const TARGET_COLUMNS = ["app_version", "build_number", "runtime_version", "channel", "update_id"] as const;

export const createDiagnosticRelease = (db: DB) => {
  const { all } = reader(db);
  const releases = (sql: string, ...args: (string | null)[]) => all(sql, ...(args as string[])) as unknown as Release[];
  const commitsOf = (found: readonly Release[]) => [...new Set(found.map((r) => r.commit_sha))];

  /** Whether a deployment is registered with something else than what the occurrence says. Unknown is not different. */
  const contradicts = (appId: string, d: Declared) => {
    const rows = all(
      `SELECT d.environment, t.* FROM deployments d LEFT JOIN deployment_targets t
         ON t.app_id = d.app_id AND t.deployment_id = d.id AND t.platform = ?
       WHERE d.app_id = ? AND d.id = ?`,
      d.platform ?? "",
      appId,
      d.deployment_id!,
    );
    const differs = (a: unknown, b: unknown) => a !== null && a !== undefined && b !== null && a !== b;
    return rows.some(
      (row: Row) => differs(row.environment, d.environment) || TARGET_COLUMNS.some((column) => differs(row[column], d[column])),
    );
  };

  /** The commit by the IDs that identify one release: its own, a deployment of it or an OTA update of it. */
  const sourceOf = (appId: string, d: Declared, clean: Cleaner): Source => {
    const none = (status: Source["status"], matchedBy: Source["matchedBy"] = []): Source => ({
      status,
      commitSha: null,
      repository: null,
      releaseId: null,
      matchedBy,
    });
    const claims: { by: Source["matchedBy"][number]; found: Release[] }[] = [];
    if (d.deployment_id)
      claims.push({
        by: "deploymentId",
        found: releases(
          `SELECT r.id, r.commit_sha, r.repository FROM deployments d JOIN releases r ON r.app_id = d.app_id AND r.id = d.release_id
           WHERE d.app_id = ? AND d.id = ?`,
          appId,
          d.deployment_id,
        ),
      });
    if (d.release_id)
      claims.push({
        by: "releaseId",
        found: releases("SELECT id, commit_sha, repository FROM releases WHERE app_id = ? AND id = ?", appId, d.release_id),
      });
    if (d.update_id)
      claims.push({
        by: "updateId",
        found: releases(
          `SELECT DISTINCT r.id, r.commit_sha, r.repository FROM deployment_targets t
           JOIN deployments d ON d.app_id = t.app_id AND d.id = t.deployment_id
           JOIN releases r ON r.app_id = d.app_id AND r.id = d.release_id
           WHERE t.app_id = ? AND t.update_id = ? AND (? IS NULL OR t.platform = ?)`,
          appId,
          d.update_id,
          d.platform,
          d.platform,
        ),
      });
    if (claims.length === 0) return none("undeclared");
    const registered = claims.filter((claim) => claim.found.length > 0);
    const matchedBy = registered.map((claim) => claim.by);
    if (registered.length === 0) return none("unregistered");
    if (matchedBy.includes("deploymentId") && contradicts(appId, d)) return none("conflict", matchedBy);
    const agreed = registered[0]!.found.filter((r) => registered.every((claim) => claim.found.some((x) => x.id === r.id)));
    if (agreed.length === 0) return none("conflict", matchedBy);
    const commits = commitsOf(agreed);
    if (commits.length > 1) return none("ambiguous", matchedBy);
    const repositories = new Set(agreed.map((r) => r.repository));
    return {
      status: "resolved",
      commitSha: commits[0]!,
      repository: repositories.size === 1 ? clean.identifier(agreed[0]!.repository, 300) : null,
      releaseId: agreed.length === 1 ? clean.identifier(agreed[0]!.id) : null,
      matchedBy,
    };
  };

  /**
   * The commit of the binary, when a single one is registered for that platform, version and build. Only a guess: an
   * update that the occurrence does not mention may have replaced the JavaScript of the binary.
   */
  const commitOfBuild = (appId: string, d: Declared): string | null => {
    if (!d.platform || !d.app_version || !d.build_number || d.update_id) return null;
    const build = [appId, d.platform, d.app_version, d.build_number];
    const commits = commitsOf(
      releases(
        `SELECT r.id, r.commit_sha, r.repository FROM artifacts a
         JOIN release_artifacts l ON l.app_id = a.app_id AND l.artifact_id = a.id
         JOIN releases r ON r.app_id = l.app_id AND r.id = l.release_id
         WHERE a.app_id = ? AND a.platform = ? AND a.app_version = ? AND a.build_number = ?
         UNION
         SELECT r.id, r.commit_sha, r.repository FROM deployment_targets t
         JOIN deployments d ON d.app_id = t.app_id AND d.id = t.deployment_id
         JOIN releases r ON r.app_id = d.app_id AND r.id = d.release_id
         WHERE t.app_id = ? AND t.platform = ? AND t.app_version = ? AND t.build_number = ? AND t.update_id IS NULL`,
        ...build,
        ...build,
      ),
    );
    return commits.length === 1 ? commits[0]! : null;
  };

  const facts = (appId: string, d: Declared, clean: Cleaner): DiagnosticFacts["release"] => ({
    ...describeDeclared(d, clean),
    source: sourceOf(appId, d, clean),
  });

  /** An inference for the package, or none when the commit is already known or nothing single matches. */
  const inferences = (appId: string, d: Declared, source: Source): IssueDiagnostic["inferences"] => {
    if (source.status !== "undeclared" && source.status !== "unregistered") return [];
    const commit = commitOfBuild(appId, d);
    if (!commit) return [];
    return [
      {
        kind: "commit_of_build",
        value: commit,
        basis: ["/facts/release/platform", "/facts/release/appVersion", "/facts/release/buildNumber"],
        caveat:
          "It is the only commit registered for this build, but the app did not say its release. An OTA update could have been running instead.",
      },
    ];
  };

  return { facts, inferences };
};
