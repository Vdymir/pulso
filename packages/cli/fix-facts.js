// What `pulso fix report` sends about an attempt to fix an issue. The records of `pulso reproduce` and `pulso regression`
// have logs, screens, steps and paths, and none of that leaves this machine: only the values named here, one by one,
// after checking that each one is what its name says.
import { refuse } from "./checkout-source.js";
import { COMMIT } from "./ota-evidence.js";
import { PLATFORMS } from "./reproduce-case.js";
import { readText } from "./reproduce-evidence.js";

const SHA256 = /^[0-9a-f]{64}$/;
const OUTCOMES = ["reproduced", "not-reproduced", "blocked"];

/** The same rule as the server: the exact https address that a browser would show, with nothing that can hide a secret. */
export const isLink = (value) =>
  value.length <= 300 && /^https:\/\/[^\s@?#\\]+$/.test(value) && URL.canParse(value) && new URL(value).href === value;

const readRecord = (path, format, { app, issue }, tr) => {
  const { sha256, lines } = readText(path, tr);
  let found;
  try {
    found = JSON.parse(lines.join("\n"));
  } catch {
    // The same answer as for another file.
  }
  if (found?.format !== `pulso.issue-${format}` || found.version !== 1)
    throw refuse(tr(`${path} is not a record of pulso ${format}`, `${path} no es un registro de pulso ${format}`));
  if (found.app !== app || found.issue?.id !== issue)
    throw refuse(tr(`${path} is of another app or issue`, `${path} es de otra app o incidencia`));
  return { record: found, recordSha256: sha256 };
};

const requireAll = (path, checks, tr) => {
  if (!checks.every(Boolean)) throw refuse(tr(`${path} is damaged`, `${path} está dañado`));
};
/** Whether a verdict is the one that its own checks give. */
const agrees = (verdict, checks) =>
  typeof verdict === "boolean" &&
  Array.isArray(checks) &&
  (!verdict || (checks.length > 0 && checks.every((check) => check?.status === "pass")));

const reproductionOf = (path, values, tr) => {
  const { record, recordSha256 } = readRecord(path, "reproduction", values, tr);
  const { source, scenario, issue, result, checks } = record;
  requireAll(
    path,
    [
      OUTCOMES.includes(result?.outcome),
      agrees(result?.confirmed, checks),
      !result?.confirmed || result.outcome === "reproduced",
      COMMIT.test(source?.commitSha),
      PLATFORMS.includes(scenario?.platform),
      SHA256.test(issue.diagnosticSha256),
    ],
    tr,
  );
  const fact = {
    outcome: result.outcome,
    confirmed: result.confirmed,
    commitSha: source.commitSha,
    platform: scenario.platform,
    diagnosticSha256: issue.diagnosticSha256,
    recordSha256,
  };
  return { fact, affectedCommit: source.commitSha, repository: source.repository };
};

const regressionOf = (path, values, tr) => {
  const { record, recordSha256 } = readRecord(path, "regression", values, tr);
  const { before, after, platform, test, result, checks } = record;
  requireAll(
    path,
    [
      agrees(result?.proven, checks),
      COMMIT.test(before?.commitSha),
      COMMIT.test(after?.commitSha),
      PLATFORMS.includes(platform),
      SHA256.test(test?.sha256),
    ],
    tr,
  );
  const fact = {
    proven: result.proven,
    affectedCommit: before.commitSha,
    fixedCommit: after.commitSha,
    platform,
    testSha256: test.sha256,
    recordSha256,
  };
  const { reproductionSha256 } = record.issue;
  return { fact, affectedCommit: before.commitSha, repository: record.repository, reproductionSha256 };
};

/** The body of the request, from the records and the flags. */
export const factsOf = (values, tr) => {
  const reproduction = values.reproduction ? reproductionOf(values.reproduction, values, tr) : null;
  const regression = values.regression ? regressionOf(values.regression, values, tr) : null;
  if (reproduction && regression && regression.reproductionSha256 !== reproduction.fact.recordSha256)
    throw refuse(tr("The regression test is of another reproduction", "La prueba de regresión es de otra reproducción"));
  /** What the records and the flag say of the same thing, which has to be one value. */
  const single = (name, flag) => {
    const said = [...new Set([values[flag], reproduction?.[name], regression?.[name]].filter((value) => value !== undefined))];
    if (said.length > 1)
      throw refuse(tr(`The records and flags do not agree on --${flag}`, `Los registros y opciones no coinciden en --${flag}`));
    return said[0];
  };
  const repository = single("repository", "repository");
  if (repository !== undefined && !(typeof repository === "string" && isLink(repository)))
    throw refuse(
      tr(
        "The repository is not an https URL without user, query or fragment",
        "El repositorio no es una URL https sin usuario, consulta ni fragmento",
      ),
    );
  const { pr, commit, ci, release, deployment } = values;
  // JSON leaves out what is undefined, which is what nobody reported.
  return JSON.parse(
    JSON.stringify({
      affectedCommit: single("affectedCommit", "affected-commit"),
      repository,
      reproduction: reproduction?.fact,
      regression: regression?.fact,
      pullRequestUrl: pr,
      fixCommit: commit,
      ci: ci && { status: ci, commitSha: values["ci-commit"] ?? commit, url: values["ci-url"] },
      declaredReleases: release && [release],
      declaredDeployments: deployment && [deployment],
    }),
  );
};
