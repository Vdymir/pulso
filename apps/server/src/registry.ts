// The release registry: which commit and files are behind a releaseId, and what each deploymentId put where.
// Everything registered is final. Repeating a request changes nothing, and one that says something else is refused.
import { Data } from "effect";
import { type DB, tx } from "./db.ts";
import type {
  ArtifactInput,
  DeploymentInput,
  DeploymentQuery,
  ReleaseInput,
  ReleaseQuery,
  TargetInput,
} from "./registry-schemas.ts";

/** Why a request cannot be done, as the API answers it. */
export class RegistryProblem extends Data.TaggedError("RegistryProblem")<{
  readonly error: string;
  /** Fields of the request that contradict what is registered, such as "targets.0.buildNumber". */
  readonly conflicts?: string[];
}> {}

type ReleaseRow = { seq: number; id: string; commit_sha: string; repository: string | null; created_at: number };
type ArtifactRow = {
  id: string;
  platform: string | null;
  app_version: string | null;
  build_number: string | null;
  runtime_version: string | null;
  created_at: number;
};
type DeploymentRow = Pick<ReleaseRow, "seq" | "id" | "commit_sha" | "repository" | "created_at"> & {
  release_id: string;
  environment: string;
};
type TargetRow = Omit<ArtifactRow, "id" | "platform"> & {
  platform: string;
  artifact_id: string | null;
  channel: string | null;
  update_id: string | null;
};

const artifactOf = (row: ArtifactRow) => ({
  artifactId: row.id,
  platform: row.platform,
  appVersion: row.app_version,
  buildNumber: row.build_number,
  runtimeVersion: row.runtime_version,
  createdAt: row.created_at,
});
const targetOf = (row: TargetRow) => ({
  platform: row.platform,
  artifactId: row.artifact_id,
  appVersion: row.app_version,
  buildNumber: row.build_number,
  runtimeVersion: row.runtime_version,
  channel: row.channel,
  updateId: row.update_id,
  createdAt: row.created_at,
});

/** What an artifact says about itself, which also describes every target that ships it. */
const BUILD_FIELDS = ["platform", "appVersion", "buildNumber", "runtimeVersion"] as const;
const TARGET_FIELDS = [...BUILD_FIELDS, "artifactId", "channel", "updateId"] as const;

/** The fields whose values differ. A missing value is unknown, which is not the same as any known one. */
const differing = <K extends string>(
  fields: readonly K[],
  a: { readonly [P in K]?: string | null | undefined },
  b: { readonly [P in K]?: string | null | undefined },
): string[] => fields.filter((field) => (a[field] ?? null) !== (b[field] ?? null));

export const createRegistry = (db: DB, now: () => number) => {
  const releaseRow = db.prepare("SELECT * FROM releases WHERE app_id = ? AND id = ?");
  const artifactRow = db.prepare("SELECT * FROM artifacts WHERE app_id = ? AND id = ?");
  const releaseArtifacts = db.prepare(
    `SELECT a.* FROM release_artifacts r JOIN artifacts a ON a.app_id = r.app_id AND a.id = r.artifact_id
     WHERE r.app_id = ? AND r.release_id = ? ORDER BY r.rowid`,
  );
  const isLinked = db.prepare("SELECT 1 FROM release_artifacts WHERE app_id = ? AND release_id = ? AND artifact_id = ?");
  const deploymentSql = `SELECT d.*, r.commit_sha, r.repository FROM deployments d
    JOIN releases r ON r.app_id = d.app_id AND r.id = d.release_id WHERE d.app_id = ?`;
  const deploymentRow = db.prepare(`${deploymentSql} AND d.id = ?`);
  const targetRows = db.prepare("SELECT * FROM deployment_targets WHERE app_id = ? AND deployment_id = ? ORDER BY rowid");
  const otaUpdate = db.prepare(
    `SELECT platform, runtime_version AS runtimeVersion, channel FROM ota_updates WHERE app_id = ? AND id = ?`,
  );

  const describeRelease = (appId: string, row: ReleaseRow) => ({
    releaseId: row.id,
    commitSha: row.commit_sha,
    repository: row.repository,
    createdAt: row.created_at,
    artifacts: (releaseArtifacts.all(appId, row.id) as ArtifactRow[]).map(artifactOf),
  });
  /** With the commit of its release, so one read answers what code an event ran on. */
  const describeDeployment = (appId: string, row: DeploymentRow) => ({
    deploymentId: row.id,
    releaseId: row.release_id,
    environment: row.environment,
    commitSha: row.commit_sha,
    repository: row.repository,
    createdAt: row.created_at,
    targets: (targetRows.all(appId, row.id) as TargetRow[]).map(targetOf),
  });

  const release = (appId: string, id: string) => {
    const row = releaseRow.get(appId, id) as ReleaseRow | undefined;
    return row ? describeRelease(appId, row) : null;
  };
  const deployment = (appId: string, id: string) => {
    const row = deploymentRow.get(appId, id) as DeploymentRow | undefined;
    return row ? describeDeployment(appId, row) : null;
  };

  /** Runs a change that stores everything or, when it throws a problem, nothing. */
  const attempt = <T>(change: () => T): T | RegistryProblem => {
    try {
      return tx(db, change);
    } catch (error) {
      if (error instanceof RegistryProblem) return error;
      throw error;
    }
  };
  const refuseConflicts = (what: string, conflicts: string[]) => {
    if (conflicts.length > 0)
      throw new RegistryProblem({ error: `${what} with different values: ${conflicts.join(", ")}`, conflicts });
  };

  /** Links a file to a release, and says whether that was new. */
  const addArtifact = (appId: string, releaseId: string, artifact: ArtifactInput, index: number) => {
    const { artifactId } = artifact;
    const known = artifactRow.get(appId, artifactId) as ArtifactRow | undefined;
    if (known) {
      const conflicts = differing(BUILD_FIELDS, artifact, artifactOf(known)).map((field) => `artifacts.${index}.${field}`);
      refuseConflicts(`Artifact ${artifactId} is already registered`, conflicts);
    } else
      db.prepare(
        `INSERT INTO artifacts (app_id, id, platform, app_version, build_number, runtime_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        appId,
        artifactId,
        artifact.platform ?? null,
        artifact.appVersion ?? null,
        artifact.buildNumber ?? null,
        artifact.runtimeVersion ?? null,
        now(),
      );
    if (isLinked.get(appId, releaseId, artifactId)) return false;
    db.prepare("INSERT INTO release_artifacts (app_id, release_id, artifact_id) VALUES (?, ?, ?)").run(
      appId,
      releaseId,
      artifactId,
    );
    return true;
  };

  /** Registers a release, or adds files to it. `added` names the new ones. */
  const registerRelease = (appId: string, input: ReleaseInput) =>
    attempt(() => {
      const { releaseId, commitSha, repository, artifacts = [] } = input;
      const existing = release(appId, releaseId);
      if (existing)
        refuseConflicts(`Release ${releaseId} is already registered`, differing(["commitSha", "repository"], input, existing));
      else
        db.prepare("INSERT INTO releases (app_id, id, commit_sha, repository, created_at) VALUES (?, ?, ?, ?, ?)").run(
          appId,
          releaseId,
          commitSha,
          repository ?? null,
          now(),
        );
      const added = artifacts.filter((artifact, i) => addArtifact(appId, releaseId, artifact, i)).map((a) => a.artifactId);
      return { release: release(appId, releaseId)!, created: !existing, added };
    });

  /** The target with what its artifact says about itself, so both ways of describing it are the same target. */
  const completeTarget = (appId: string, releaseId: string, target: TargetInput, index: number) => {
    if (!target.artifactId) return target;
    if (!isLinked.get(appId, releaseId, target.artifactId))
      throw new RegistryProblem({ error: `Artifact ${target.artifactId} is not registered in release ${releaseId}` });
    const artifact = artifactOf(artifactRow.get(appId, target.artifactId) as ArtifactRow);
    const conflicts = BUILD_FIELDS.filter((f) => artifact[f] !== null && target[f] !== undefined && target[f] !== artifact[f]);
    refuseConflicts(
      `Artifact ${target.artifactId} is registered`,
      conflicts.map((field) => `targets.${index}.${field}`),
    );
    return {
      ...target,
      appVersion: target.appVersion ?? artifact.appVersion,
      buildNumber: target.buildNumber ?? artifact.buildNumber,
      runtimeVersion: target.runtimeVersion ?? artifact.runtimeVersion,
    };
  };

  /** Pulso knows the updates it serves. One from another service, or not published yet, is taken as declared. */
  const checkUpdate = (appId: string, target: ReturnType<typeof completeTarget>, index: number) => {
    const { updateId } = target;
    const update = updateId ? otaUpdate.get(appId, updateId) : undefined;
    if (!update) return;
    const conflicts = (["platform", "runtimeVersion", "channel"] as const).filter(
      (field) => typeof target[field] === "string" && target[field] !== update[field],
    );
    refuseConflicts(
      `Update ${updateId} is published`,
      conflicts.map((field) => `targets.${index}.${field}`),
    );
  };

  /** Registers a deployment, or adds platforms to it. `added` names the new ones. */
  const registerDeployment = (appId: string, input: DeploymentInput) =>
    attempt(() => {
      const { deploymentId, releaseId, environment } = input;
      const existing = deployment(appId, deploymentId);
      if (existing)
        refuseConflicts(
          `Deployment ${deploymentId} is already registered`,
          differing(["releaseId", "environment"], input, existing),
        );
      else {
        if (!releaseRow.get(appId, releaseId))
          throw new RegistryProblem({ error: `Release ${releaseId} is not registered. Register it first` });
        db.prepare("INSERT INTO deployments (app_id, id, release_id, environment, created_at) VALUES (?, ?, ?, ?, ?)").run(
          appId,
          deploymentId,
          releaseId,
          environment,
          now(),
        );
      }
      const added: string[] = [];
      for (const [i, declared] of input.targets.entries()) {
        const target = completeTarget(appId, releaseId, declared, i);
        const known = existing?.targets.find((t) => t.platform === target.platform);
        if (known) {
          const conflicts = differing(TARGET_FIELDS, target, known).map((field) => `targets.${i}.${field}`);
          refuseConflicts(`Deployment ${deploymentId} is already registered`, conflicts);
          continue;
        }
        checkUpdate(appId, target, i);
        db.prepare(
          `INSERT INTO deployment_targets (app_id, deployment_id, platform, artifact_id, app_version, build_number,
             runtime_version, channel, update_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          appId,
          deploymentId,
          target.platform,
          target.artifactId ?? null,
          target.appVersion ?? null,
          target.buildNumber ?? null,
          target.runtimeVersion ?? null,
          target.channel ?? null,
          target.updateId ?? null,
          now(),
        );
        added.push(target.platform);
      }
      return { deployment: deployment(appId, deploymentId)!, created: !existing, added };
    });

  /** One page, newest first, and the cursor of the next one. */
  const paged = <Row extends { seq: number }, T>(rows: Row[], limit: number, describe: (row: Row) => T) => {
    const page = rows.slice(0, limit);
    return { items: page.map(describe), next: rows.length > limit ? page.at(-1)!.seq : null };
  };

  const listReleases = (appId: string, { commitSha, artifactId, before, limit }: ReleaseQuery) => {
    const rows = db
      .prepare(
        `SELECT * FROM releases r WHERE r.app_id = ?1 AND (?2 IS NULL OR r.commit_sha = ?2)
         AND (?3 IS NULL OR EXISTS (SELECT 1 FROM release_artifacts a
           WHERE a.app_id = r.app_id AND a.release_id = r.id AND a.artifact_id = ?3))
         AND (?4 IS NULL OR r.seq < ?4) ORDER BY r.seq DESC LIMIT ?5`,
      )
      .all(appId, commitSha ?? null, artifactId ?? null, before ?? null, limit + 1) as ReleaseRow[];
    const { items, next } = paged(rows, limit, (row) => describeRelease(appId, row));
    return { releases: items, next };
  };

  /** Every filter about a build must hold for the same platform of the deployment. */
  const listDeployments = (appId: string, query: DeploymentQuery) => {
    const { limit, before, releaseId, environment } = query;
    const where: string[] = [];
    const args: (string | number)[] = [];
    const when = (clause: string, value: string | number | undefined) => {
      if (value === undefined) return;
      where.push(clause);
      args.push(value);
    };
    when("d.release_id = ?", releaseId);
    when("d.environment = ?", environment);
    when("d.seq < ?", before);
    const target: string[] = [];
    for (const [column, value] of [
      ["platform", query.platform],
      ["artifact_id", query.artifactId],
      ["app_version", query.appVersion],
      ["build_number", query.buildNumber],
      ["runtime_version", query.runtimeVersion],
      ["channel", query.channel],
      ["update_id", query.updateId],
    ] as const) {
      if (value === undefined) continue;
      target.push(`t.${column} = ?`);
      args.push(value);
    }
    if (target.length > 0)
      where.push(
        `EXISTS (SELECT 1 FROM deployment_targets t WHERE t.app_id = d.app_id AND t.deployment_id = d.id AND ${target.join(" AND ")})`,
      );
    const rows = db
      .prepare(`${deploymentSql}${where.map((clause) => ` AND ${clause}`).join("")} ORDER BY d.seq DESC LIMIT ?`)
      .all(appId, ...args, limit + 1) as DeploymentRow[];
    const { items, next } = paged(rows, limit, (row) => describeDeployment(appId, row));
    return { deployments: items, next };
  };

  /** Deletes a release registered by mistake. Its deployments go first, so none is left without its commit. */
  const removeRelease = (appId: string, id: string) =>
    attempt(() => {
      const removed = release(appId, id);
      if (!removed) return null;
      if (db.prepare("SELECT 1 FROM deployments WHERE app_id = ? AND release_id = ? LIMIT 1").get(appId, id))
        throw new RegistryProblem({ error: `Release ${id} has deployments. Delete them first` });
      db.prepare("DELETE FROM releases WHERE app_id = ? AND id = ?").run(appId, id);
      db.prepare(
        `DELETE FROM artifacts WHERE app_id = ?1 AND NOT EXISTS (
           SELECT 1 FROM release_artifacts r WHERE r.app_id = ?1 AND r.artifact_id = artifacts.id)`,
      ).run(appId);
      return removed;
    });

  const removeDeployment = (appId: string, id: string) =>
    attempt(() => {
      const removed = deployment(appId, id);
      if (removed) db.prepare("DELETE FROM deployments WHERE app_id = ? AND id = ?").run(appId, id);
      return removed;
    });

  return {
    release,
    deployment,
    registerRelease,
    registerDeployment,
    listReleases,
    listDeployments,
    removeRelease,
    removeDeployment,
  };
};
