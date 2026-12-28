// Which code an issue ran on, for `pulso checkout`. The diagnostic is untrusted: it only names IDs to look up, and the
// commit and repository are used when the release registry says the same (protocol/release-registry.md).
import { readFileSync, statSync } from "node:fs";
import { COMMIT } from "./ota-evidence.js";

/** A package weighs 128 KiB at most. The rest is for tools that indent it. */
const MAX_DIAGNOSTIC_BYTES = 1_000_000;
const REPOSITORY = /^https:\/\/[^\s@?#]+$/;
const UPDATE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** The most deployments of one update that are compared, which is a whole page of the registry. */
const PAGE = 200;

/** The request was understood and the answer is no: exit code 2, to tell it from a wrong flag or a network error. */
export const refuse = (message) => Object.assign(Error(message), { exitCode: 2 });

const isId = (value) => typeof value === "string" && value !== "" && value.length <= 100;
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export const readDiagnostic = (path, tr) => {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > MAX_DIAGNOSTIC_BYTES)
    throw refuse(tr("The diagnostic is not a file of up to 1 MB", "El diagnóstico no es un archivo de hasta 1 MB"));
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw refuse(tr("The diagnostic is not valid JSON", "El diagnóstico no es JSON válido"));
  }
};

const fetchDiagnostic = (api, { issue, occurrence }, tr) => {
  // A URL resolves these, so they would lead to another route.
  if (issue === "." || issue === "..") throw Error(tr("Invalid issue ID", "ID de incidencia inválido"));
  const query = occurrence ? "?" + new URLSearchParams({ occurrence }) : "";
  return api("GET", `/issues/${encodeURIComponent(issue)}/diagnostic${query}`);
};

/** What a diagnostic says about its code, once its shape is right and it claims a single commit. */
export const claimOf = (diagnostic, app, tr) => {
  if (!isObject(diagnostic) || diagnostic.format !== "pulso.issue-diagnostic" || diagnostic.version !== 1)
    throw refuse(
      tr(
        "It is not an issue diagnostic of version 1. Download it from the issue, or use pulso_issue_diagnostic",
        "No es un diagnóstico de incidencia de la versión 1. Descárgalo desde la incidencia o usa pulso_issue_diagnostic",
      ),
    );
  if (diagnostic.app?.id !== app) throw refuse(tr("The diagnostic is of another app", "El diagnóstico es de otra app"));
  const { issue, occurrence, release } = diagnostic.facts ?? {};
  if (!isId(issue?.id) || !isId(occurrence?.id) || !isObject(release) || !isObject(release.source))
    throw refuse(tr("The diagnostic does not describe an occurrence", "El diagnóstico no describe ninguna ocurrencia"));
  const { status, commitSha, repository } = release.source;
  if (status !== "resolved") {
    const reason =
      {
        undeclared: tr("the app did not say its release", "la app no dijo su versión"),
        unregistered: tr("CI did not register its release", "CI no registró su versión"),
        ambiguous: tr("its IDs lead to several commits", "sus ID llevan a varios commits"),
        conflict: tr("its IDs contradict what is registered", "sus ID contradicen lo registrado"),
      }[status] ?? tr("its state is unknown", "su estado es desconocido");
    throw refuse(tr(`The commit is not known: ${reason}`, `No se conoce el commit: ${reason}`));
  }
  if (typeof commitSha !== "string" || !COMMIT.test(commitSha))
    throw refuse(tr("The diagnostic has no full commit SHA", "El diagnóstico no tiene un SHA de commit completo"));
  if (typeof repository !== "string" || !REPOSITORY.test(repository))
    throw refuse(
      tr(
        "The release was registered without a single repository, so its commit cannot be tied to one",
        "La versión se registró sin un repositorio único, así que su commit no se puede vincular a ninguno",
      ),
    );
  return { issueId: issue.id, occurrenceId: occurrence.id, commitSha, repository, declared: release };
};

const TARGET_FIELDS = ["appVersion", "buildNumber", "runtimeVersion", "channel", "updateId"];
/** Whether a deployment is registered with something else than what the occurrence says. Unknown is not different. */
const contradicts = (deployment, declared) => {
  const differs = (a, b) => (a ?? null) !== null && (b ?? null) !== null && a !== b;
  const target = deployment.targets?.find(({ platform }) => platform === declared.platform);
  return (
    differs(deployment.environment, declared.environment) ||
    TARGET_FIELDS.some((field) => differs(target?.[field], declared[field]))
  );
};

/** What the registry has now about each ID that the occurrence declared, without the ones that it does not know. */
const lookUp = async (api, declared, tr) => {
  const one = async (route, id) => {
    if (!isId(id) || id === "." || id === "..") return [];
    try {
      return [await api("GET", `/${route}/${encodeURIComponent(id)}`)];
    } catch (error) {
      if (error.status === 404) return [];
      throw error;
    }
  };
  const updates = async () => {
    const { updateId, platform } = declared;
    if (typeof updateId !== "string" || !UPDATE_ID.test(updateId)) return [];
    const { deployments, next } = await api("GET", "/deployments?" + new URLSearchParams({ updateId, limit: String(PAGE) }));
    if (next !== null)
      throw refuse(tr("The update has too many deployments to compare", "La actualización tiene demasiados despliegues"));
    return deployments.filter(({ targets }) =>
      targets.some((target) => target.updateId === updateId && (!platform || target.platform === platform)),
    );
  };
  const [deployment, release, update] = await Promise.all([
    one("deployments", declared.deploymentId),
    one("releases", declared.releaseId),
    updates(),
  ]);
  if (deployment.some((found) => contradicts(found, declared)))
    throw refuse(tr("The occurrence contradicts its registered deployment", "La ocurrencia contradice su despliegue registrado"));
  return [
    { by: "deploymentId", found: deployment },
    { by: "releaseId", found: release },
    { by: "updateId", found: update },
  ].filter(({ found }) => found.length > 0);
};

/** The commit and repository of an occurrence, confirmed by the registry. It throws instead of choosing one. */
export const resolveSource = async ({ api, values, tr }) => {
  const diagnostic = values.file ? readDiagnostic(values.file, tr) : await fetchDiagnostic(api, values, tr);
  const { declared, ...claim } = claimOf(diagnostic, values.app, tr);
  const registered = await lookUp(api, declared, tr);
  if (registered.length === 0)
    throw refuse(
      tr(
        "The registry has none of the IDs of the diagnostic, or the token cannot read this app",
        "El registro no tiene ninguno de los ID del diagnóstico, o el token no puede leer esta app",
      ),
    );
  const agreed = registered[0].found.filter(({ releaseId }) =>
    registered.every(({ found }) => found.some((other) => other.releaseId === releaseId)),
  );
  const matches = ({ commitSha, repository }) => commitSha === claim.commitSha && repository === claim.repository;
  if (agreed.length === 0 || !agreed.every(matches))
    throw refuse(
      tr(
        "The registry does not confirm the commit and repository of the diagnostic. Download it again",
        "El registro no confirma el commit y el repositorio del diagnóstico. Descárgalo otra vez",
      ),
    );
  return {
    ...claim,
    releaseIds: [...new Set(agreed.map(({ releaseId }) => releaseId))],
    matchedBy: registered.map(({ by }) => by),
  };
};
