// What other jobs and the release registry say about an export: its commit, its release, the native builds that can run
// it and its test results. None of it is inside the export, so it may be missing.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PLATFORMS } from "./ota-build.js";
import { fail, missing, pass } from "./ota-report.js";

export const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const KINDS = ["unit", "integration", "e2e"];

/** The commit checked out in the project and whether tracked files differ from it, or null outside of Git. */
export const readCommit = (directory) => {
  // Without optional locks, `git status` does not even refresh the index.
  const git = (...args) =>
    execFileSync("git", ["--no-optional-locks", "-C", directory, ...args], {
      encoding: "utf8",
      maxBuffer: 50_000_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  try {
    return { sha: git("rev-parse", "HEAD"), modified: git("status", "--porcelain", "--untracked-files=no") !== "" };
  } catch {
    return null;
  }
};

export const checkCommit = ({ head, expected, tr }) => {
  if (!head) return missing(tr("The project is not in a Git checkout", "El proyecto no está en un checkout de Git"));
  if (expected && expected !== head.sha)
    return fail(tr(`The checkout is at ${head.sha}, not at ${expected}`, `El checkout está en ${head.sha}, no en ${expected}`));
  if (head.modified)
    return missing(
      tr(
        "Tracked files have uncommitted changes, so the export may not come from this commit",
        "Hay archivos versionados con cambios sin confirmar, así que el export puede no salir de este commit",
      ),
    );
  return pass(tr("The checkout is at this commit, without changes", "El checkout está en este commit, sin cambios"));
};

const withoutId = (tr) => tr("The export has no ID because it lacks files", "El export no tiene ID porque le faltan archivos");

/** Reads from the registry, or returns null when it does not have it or the token cannot see it. */
const lookUp = async (registry, path) => {
  try {
    return { found: await registry("GET", path) };
  } catch (error) {
    if (error.status !== 403 && error.status !== 404) throw error;
    return { reason: error.message };
  }
};

/** The release must be of the same commit and list this very export. */
export const checkRelease = async ({ registry, releaseId, artifactId, commitSha, runtimes, tr }) => {
  if (!releaseId)
    return missing(
      tr("Pass --release to compare the export with the registry", "Pasa --release para comparar el export con el registro"),
    );
  const { found: release, reason } = await lookUp(registry, "/releases/" + encodeURIComponent(releaseId));
  if (!release)
    return missing(tr(`Release ${releaseId} was not found: ${reason}`, `No se encontró la versión ${releaseId}: ${reason}`));
  if (commitSha && release.commitSha !== commitSha)
    return fail(
      tr(
        `Release ${releaseId} is registered with commit ${release.commitSha}`,
        `La versión ${releaseId} está registrada con el commit ${release.commitSha}`,
      ),
    );
  if (!artifactId) return missing(withoutId(tr));
  const artifact = release.artifacts.find((candidate) => candidate.artifactId === artifactId);
  if (!artifact)
    return missing(
      tr(
        `Release ${releaseId} does not list this export among its ${release.artifacts.length} artifacts`,
        `La versión ${releaseId} no incluye este export entre sus ${release.artifacts.length} artefactos`,
      ),
    );
  const other = artifact.runtimeVersion && runtimes.find((version) => version !== artifact.runtimeVersion);
  if (other)
    return fail(
      tr(
        `The export is registered with runtime ${artifact.runtimeVersion}, but the project has ${other}`,
        `El export está registrado con el runtime ${artifact.runtimeVersion}, pero el proyecto tiene ${other}`,
      ),
    );
  if (!commitSha)
    return missing(tr("The release cannot be compared without a commit", "La versión no se puede comparar sin un commit"));
  return pass(tr(`Release ${releaseId} lists this export and commit`, `La versión ${releaseId} incluye este export y commit`));
};

/** Whether a native build that was deployed has this runtime version, so somebody can receive the update. */
export const checkBuild = async ({ registry, platform, runtimeVersion, channel, tr }) => {
  if (!runtimeVersion) return missing(tr("The runtime version is unknown", "No se conoce la versión de runtime"));
  const query = new URLSearchParams({ platform, runtimeVersion, limit: "200" });
  const { found, reason } = await lookUp(registry, "/deployments?" + query);
  if (!found) return missing(tr(`The registry cannot be read: ${reason}`, `No se puede leer el registro: ${reason}`));
  for (const { deploymentId, environment, targets } of found.deployments) {
    // A target with an update is an earlier OTA update, not a native build.
    const build = targets.find(
      (t) =>
        t.platform === platform &&
        t.runtimeVersion === runtimeVersion &&
        !t.updateId &&
        (t.channel === null || t.channel === channel),
    );
    if (!build) continue;
    const name = [build.appVersion, build.buildNumber && `(${build.buildNumber})`].filter(Boolean).join(" ") || "?";
    return pass(
      tr(
        `Build ${name} has this runtime in ${environment}, deployment ${deploymentId}`,
        `La build ${name} tiene este runtime en ${environment}, despliegue ${deploymentId}`,
      ),
    );
  }
  return missing(
    tr(
      `No native build is registered with runtime ${runtimeVersion} for this channel`,
      `No hay ninguna build nativa registrada con el runtime ${runtimeVersion} para este canal`,
    ),
  );
};

const matches = (pattern) => (value) => typeof value === "string" && pattern.test(value);
const FIELDS = {
  kind: (value) => KINDS.includes(value),
  artifactId: matches(/^[0-9a-f]{64}$/),
  commitSha: matches(COMMIT),
  status: (value) => ["passed", "failed"].includes(value),
  platforms: (value) =>
    value === undefined || (Array.isArray(value) && value.length > 0 && value.every((name) => PLATFORMS.includes(name))),
  tests: (value) => value === undefined || (Number.isSafeInteger(value) && value >= 0),
  // Without user, query or fragment, so it cannot carry a credential into the report.
  url: (value) => value === undefined || matches(/^https:\/\/[^\s@?#]{1,300}$/)(value),
};

/** Reads the test results of --evidence: one JSON file, or every one in a folder. */
export const readEvidence = (path, tr) => {
  if (path === undefined) return [];
  let files;
  try {
    files = statSync(path).isDirectory()
      ? readdirSync(path)
          .filter((name) => name.endsWith(".json"))
          .sort()
          .map((name) => join(path, name))
      : [path];
  } catch {
    throw Error(tr(`There is no evidence in ${path}`, `No hay evidencia en ${path}`));
  }
  return files.map((file) => {
    let evidence;
    try {
      evidence = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw Error(tr(`${file} is not JSON`, `${file} no es JSON`));
    }
    const isObject = evidence !== null && typeof evidence === "object" && !Array.isArray(evidence);
    const wrong = isObject
      ? (Object.keys(evidence).find((name) => !Object.hasOwn(FIELDS, name)) ??
        Object.keys(FIELDS).find((name) => !FIELDS[name](evidence[name])) ??
        // Passing on one platform says nothing about the other, so an E2E run must name its own.
        (evidence.kind === "e2e" && !evidence.platforms ? "platforms" : undefined))
      : "kind";
    if (wrong) throw Error(tr(`${file} has an invalid ${wrong}`, `${file} tiene ${wrong} no válido`));
    return evidence;
  });
};

/** Only results about this export and commit count. */
export const checkTests = ({ kind, evidence, artifactId, commitSha, platforms, tr }) => {
  const given = evidence.filter((result) => result.kind === kind);
  if (given.length === 0) return missing(tr("No results were given", "No se dieron resultados"));
  if (!artifactId) return missing(withoutId(tr));
  const results = given.filter((result) => result.artifactId === artifactId);
  if (results.length === 0)
    return fail(
      tr(
        `The results are of another export, ${given[0].artifactId}`,
        `Los resultados son de otro export, ${given[0].artifactId}`,
      ),
    );
  const other = commitSha && results.find((result) => result.commitSha !== commitSha);
  if (other) return fail(tr(`The results are of commit ${other.commitSha}`, `Los resultados son del commit ${other.commitSha}`));
  const where = [...new Set(results.flatMap((result) => result.url ?? []))].join(" ");
  if (results.some((result) => result.status === "failed"))
    return fail([tr("The tests failed", "Las pruebas fallaron"), where].filter(Boolean).join(" · "));
  if (results.some((result) => result.tests === 0)) return missing(tr("The run had no tests", "La ejecución no tuvo pruebas"));
  const covered = platforms.filter((name) => results.some((result) => result.platforms?.includes(name) ?? true));
  const uncovered = platforms.filter((name) => !covered.includes(name));
  if (uncovered.length > 0)
    return missing(tr(`No results for ${uncovered.join(", ")}`, `No hay resultados de ${uncovered.join(", ")}`));
  const counts = results.map((result) => result.tests);
  const total = counts.includes(undefined) ? null : counts.reduce((sum, tests) => sum + tests, 0);
  return pass(
    [
      total === null
        ? tr("Passed on this export", "Pasaron con este export")
        : tr(`${total} passed on this export`, `${total} pasaron con este export`),
      where,
    ]
      .filter(Boolean)
      .join(" · "),
  );
};
