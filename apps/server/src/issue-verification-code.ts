// Which telemetry ran code with the fix, from what the registry says and what each record declares.
//
// A record says its deployment, release, OTA update, version and build, or some of them. The most specific one that the
// registry knows decides. When what it says fits code with and without the fix, it is unknown: never one of them.
import type { DB } from "./db.ts";
import type { IssueFixAttempt } from "./issue-fix-schemas.ts";

/** What a record says it ran. */
export interface Identity {
  app_version: string | null;
  build_number: string | null;
  runtime_version: string | null;
  update_id: string | null;
  release_id: string | null;
  deployment_id: string | null;
}
export const IDENTITY = "app_version, build_number, runtime_version, update_id, release_id, deployment_id";
export const identityKey = (x: Identity) =>
  [x.app_version, x.build_number, x.runtime_version, x.update_id?.toLowerCase(), x.release_id, x.deployment_id]
    .map((v) => v ?? "")
    .join("\u0000");

export type Basis = "commit" | "declared";
export type Place = Basis | "other" | "unknown";

type Binary = { app_version: string | null; build_number: string | null; runtime_version: string | null };
type Target = Binary & { update_id: string | null; basis: Basis };

const known = (...values: (string | null)[]) => values.some((v) => v !== null);
/** `yes` when every field that the target names is the same, `maybe` when the record leaves one out. */
const fits = (target: Binary, x: Identity) => {
  const pairs = (["app_version", "build_number", "runtime_version"] as const).map((k) => [target[k], x[k], k] as const);
  if (pairs.some(([a, b]) => a !== null && b !== null && a !== b)) return "no";
  return pairs.some(([a, b, k]) => k !== "runtime_version" && a !== null && b === null) ? "maybe" : "yes";
};

/** Everything registered with the fix, without the limit of what an attempt lists. */
const MAX_REGISTERED = 1000;

export const createFixCode = (db: DB) => {
  const releaseRows = db.prepare(
    `SELECT id, commit_sha, created_at FROM releases WHERE app_id = ?1
       AND (commit_sha = ?2 OR id IN (SELECT value FROM json_each(?3))) ORDER BY seq LIMIT ${MAX_REGISTERED}`,
  );
  const deploymentRows = db.prepare(
    `SELECT d.id, d.created_at, r.commit_sha FROM deployments d
     JOIN releases r ON r.app_id = d.app_id AND r.id = d.release_id
     WHERE d.app_id = ?1 AND (d.id IN (SELECT value FROM json_each(?2)) OR d.release_id IN (SELECT value FROM json_each(?3)))
     ORDER BY d.seq LIMIT ${MAX_REGISTERED}`,
  );
  const targetRows = db.prepare(
    `SELECT deployment_id, platform, app_version, build_number, runtime_version, update_id FROM deployment_targets
     WHERE app_id = ?1 AND deployment_id IN (SELECT value FROM json_each(?2))`,
  );
  const artifactRows = db.prepare(
    `SELECT l.release_id, a.platform, a.app_version, a.build_number, a.runtime_version FROM release_artifacts l
     JOIN artifacts a ON a.app_id = l.app_id AND a.id = l.artifact_id
     WHERE l.app_id = ?1 AND l.release_id IN (SELECT value FROM json_each(?2))`,
  );
  const isRelease = db.prepare("SELECT 1 FROM releases WHERE app_id = ? AND id = ?");
  const isDeployment = db.prepare("SELECT 1 FROM deployments WHERE app_id = ? AND id = ?");
  const isUpdate = db.prepare(
    `SELECT 1 FROM deployment_targets WHERE app_id = ?1 AND update_id IN (?2, LOWER(?2), UPPER(?2))
     UNION ALL SELECT 1 FROM ota_updates WHERE app_id = ?1 AND id = LOWER(?2) LIMIT 1`,
  );
  /** The binaries registered for a platform and version outside the fix. */
  const otherBinaries = db.prepare(
    `SELECT t.deployment_id, t.app_version, t.build_number, t.runtime_version FROM deployment_targets t
     WHERE t.app_id = ? AND t.platform = ? AND t.app_version IS ? AND t.update_id IS NULL`,
  );

  /** What has the fix, by platform. Something declared at the affected commit does not: the registry contradicts it. */
  const load = (appId: string, { reported }: IssueFixAttempt) => {
    const commit = reported.fixCommit?.value ?? null;
    const affected = reported.affectedCommit?.value ?? null;
    type Row = { id: string; commit_sha: string; created_at: number };
    let contradicted = false;
    const usable = (rows: Row[]) =>
      rows.filter((row) => {
        if (row.commit_sha !== affected) return true;
        contradicted = true;
        return false;
      });
    const basisOf = (row: Row): Basis => (row.commit_sha === commit ? "commit" : "declared");
    const releases = usable(releaseRows.all(appId, commit, JSON.stringify(reported.declaredReleases?.value ?? [])) as Row[]);
    const releaseIds = JSON.stringify(releases.map((r) => r.id));
    const deployments = usable(
      deploymentRows.all(appId, JSON.stringify(reported.declaredDeployments?.value ?? []), releaseIds) as Row[],
    );
    const byRelease = new Map(releases.map((r) => [r.id, basisOf(r)]));
    const byDeployment = new Map(deployments.map((d) => [d.id, basisOf(d)]));
    const targets = [
      ...(
        targetRows.all(appId, JSON.stringify([...byDeployment.keys()])) as (Target & {
          deployment_id: string;
          platform: string;
        })[]
      ).map((t) => ({ ...t, basis: byDeployment.get(t.deployment_id)! })),
      ...(artifactRows.all(appId, releaseIds) as (Binary & { release_id: string; platform: string | null })[]).map((t) => ({
        ...t,
        update_id: null,
        basis: byRelease.get(t.release_id)!,
      })),
    ];
    const registered = [...releases, ...deployments];

    /** Says where a record of a platform belongs. `seen` is everything that ran there, to tell the updates of a build apart. */
    const classifier = (platform: string, seen: readonly Identity[]) => {
      const own = targets.filter((t) => t.platform === platform);
      const binaries = own.filter((t) => t.update_id === null && known(t.app_version, t.build_number));
      const updates = new Map(own.flatMap((t) => (t.update_id === null ? [] : [[t.update_id.toLowerCase(), t] as const])));
      const onlyUpdates = own.filter((t) => t.update_id !== null);
      const places = new Map<string, Place>();
      const buildKey = (x: Identity) => `${x.app_version}\u0000${x.build_number}`;
      /** The updates of each build that nobody registered. */
      const strange = new Map<string, Set<string>>();
      for (const x of seen) {
        const update = x.update_id?.toLowerCase();
        if (update === undefined || updates.has(update) || isUpdate.get(appId, update)) continue;
        strange.set(buildKey(x), (strange.get(buildKey(x)) ?? new Set()).add(update));
      }

      const placeOf = (x: Identity): Place => {
        if (x.deployment_id !== null) {
          const basis = byDeployment.get(x.deployment_id);
          if (basis) return basis;
          if (isDeployment.get(appId, x.deployment_id)) return "other";
        }
        if (x.release_id !== null) {
          const basis = byRelease.get(x.release_id);
          if (basis) return basis;
          if (isRelease.get(appId, x.release_id)) return "other";
        }
        if (x.update_id !== null) {
          const target = updates.get(x.update_id.toLowerCase());
          if (target) return target.basis;
          if (isUpdate.get(appId, x.update_id)) return "other";
        }
        if (!known(x.app_version, x.build_number, x.update_id)) return "unknown";
        const found = binaries.map((t) => ({ t, fit: fits(t, x) }));
        const exact = found.filter(({ fit }) => fit === "yes").map(({ t }) => t);
        if (exact.length > 0) {
          const twin = (otherBinaries.all(appId, platform, x.app_version) as (Binary & { deployment_id: string })[]).some(
            (t) => !byDeployment.has(t.deployment_id) && fits(t, x) === "yes",
          );
          // The binary has the fix. An update that nobody registered may be the one inside it, or one that replaced it.
          if (twin || (x.update_id !== null && (strange.get(buildKey(x))?.size ?? 0) > 1)) return "unknown";
          return exact.some((t) => t.basis === "commit") ? "commit" : "declared";
        }
        if (found.some(({ fit }) => fit === "maybe")) return "unknown";
        // Crashes that the system reports later do not say the update. Expo says its runtime together with it.
        if (x.update_id === null && x.runtime_version === null && onlyUpdates.some((t) => fits(t, x) !== "no")) return "unknown";
        return "other";
      };
      return (x: Identity) => {
        const key = identityKey(x);
        let place = places.get(key);
        if (!place) places.set(key, (place = placeOf(x)));
        return place;
      };
    };

    return {
      contradicted,
      /** When the first one was registered, or null when there is none. */
      since: registered.length > 0 ? Math.min(...registered.map((r) => r.created_at)) : null,
      platforms: [...new Set(targets.flatMap((t) => t.platform ?? []))],
      classifier,
      /** Whether telemetry of the platform could name any of it. An app may declare the release or deployment itself. */
      describes: (platform: string) =>
        targets.some((t) => t.platform === platform && known(t.app_version, t.build_number, t.update_id)),
    };
  };
  return { load };
};
export type FixCode = ReturnType<ReturnType<typeof createFixCode>["load"]>;
