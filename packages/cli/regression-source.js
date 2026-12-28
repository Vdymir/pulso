// The confirmed reproduction that a regression test comes from. Somebody may have edited it, so its shape is checked.
import { refuse } from "./checkout-source.js";
import { COMMIT } from "./ota-evidence.js";
import { PLATFORMS } from "./reproduce-case.js";
import { readText } from "./reproduce-evidence.js";

const CHECKS = ["source", "platform", "error", "frame"];
const isText = (value, max = 600) => typeof value === "string" && value !== "" && value.length <= max;
const isStep = (step) =>
  typeof step === "object" &&
  step !== null &&
  (step.text === undefined
    ? /^[a-z][a-z-]{0,40}$/.test(step.action) &&
      Array.isArray(step.args) &&
      step.args.every((arg) => typeof arg === "string" && arg.length <= 600)
    : isText(step.text));

const isComplete = ({ app, issue, source, scenario, checks }) =>
  [app, issue?.id, issue?.occurrenceId].every((id) => isText(id, 100)) &&
  isText(issue.error?.type) &&
  typeof issue.error.message === "string" &&
  /^[0-9a-f]{64}$/.test(issue.diagnosticSha256) &&
  COMMIT.test(source?.commitSha) &&
  COMMIT.test(source.treeSha) &&
  isText(source.repository, 2_000) &&
  isText(source.project, 1_000) &&
  PLATFORMS.includes(scenario?.platform) &&
  isText(scenario.expected) &&
  Array.isArray(scenario.steps) &&
  scenario.steps.length > 0 &&
  scenario.steps.length <= 100 &&
  scenario.steps.every(isStep) &&
  Array.isArray(checks) &&
  CHECKS.every((name) => checks.some(({ check, status }) => check === name && status === "pass"));

export const readReproduction = (path, tr) => {
  const { sha256, lines } = readText(path, tr);
  let found;
  try {
    found = JSON.parse(lines.join("\n"));
  } catch {
    // The same answer as for another file.
  }
  if (found?.format !== "pulso.issue-reproduction" || found.version !== 1)
    throw refuse(tr("--file is not a record of pulso reproduce", "--file no es un registro de pulso reproduce"));
  if (found.result?.outcome !== "reproduced" || found.result.confirmed !== true)
    throw refuse(tr("The reproduction is not confirmed", "La reproducción no está confirmada"));
  if (!isComplete(found)) throw refuse(tr("The record is damaged", "El registro está dañado"));
  return { reproduction: found, sha256 };
};
