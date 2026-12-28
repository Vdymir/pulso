// What a report of E2E says about one run of the test. Its shape is `report-1`, from schema/report-v1.schema.json of the
// `e2e` package. An exit code is not enough: 0 also means skipped or flaky, and 1 also that the app never opened.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { refuse } from "./checkout-source.js";
import { readText } from "./reproduce-evidence.js";
import { namesError, PROJECT, TEST } from "./regression-test.js";

const MAX_SCREEN_BYTES = 2_000_000;
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value) => (Array.isArray(value) ? value.filter(isObject) : []);

export const readReport = (path, tr) => {
  const { sha256, lines } = readText(path, tr);
  let found;
  try {
    found = JSON.parse(lines.join("\n"));
  } catch {
    // The same answer as for another file.
  }
  const run = found?.run;
  if (found?.schemaVersion !== "report-1" || !isObject(run) || run.runner?.name !== "e2e" || typeof run.id !== "string")
    throw refuse(tr(`${path} is not a report.json of E2E`, `${path} no es un report.json de E2E`));
  return { path, sha256, run };
};

/** The text of the screen when the test failed, if the file next to the report is still the one that it names. */
const screenOf = ({ path }, attempt) => {
  const artifact = listOf(attempt.artifacts).find(({ id }) => id !== undefined && id === attempt.failure?.screen);
  if (typeof artifact?.path !== "string" || artifact.kind !== "log") return null;
  try {
    const folder = realpathSync(join(dirname(path), "results"));
    const file = realpathSync(join(folder, artifact.path));
    if (!file.startsWith(folder + sep) || lstatSync(file).size > MAX_SCREEN_BYTES) return null;
    const bytes = readFileSync(file);
    return createHash("sha256").update(bytes).digest("hex") === artifact.sha256 ? bytes.toString("utf8").split("\n") : null;
  } catch {
    // E2E deletes it with the next run in the same folder.
    return null;
  }
};

/** Why a run is not one complete attempt of only this test, without help, or null. */
const irregular = (run, result, attempt) => {
  const all = listOf(run.results);
  if (run.shard || run.merge || run.explore || all.length !== 1 || result.kind !== "test" || result.file !== TEST)
    return "partial";
  if (listOf(run.errors).length > 0 || run.status === "interrupted" || run.status === "error" || run.status === "blocked")
    return "run-error";
  if (result.status === "skipped" || !result.selected) return "skipped";
  if (result.status === "flaky" || listOf(result.attempts).length > 1 || result.repeat) return "retried";
  if (!attempt || result.serialGroupId) return "partial";
  if (result.expectedFailure || attempt.expectedFailure) return "expected-failure";
  if (attempt.cleanup !== "complete" || listOf(attempt.secondaryErrors).length > 0) return "run-error";
  const isAgent = (step) => step.kind === "agent" || step.agent || step.model;
  if (listOf(attempt.steps).some(isAgent) || run.usage?.modelTokens !== 0) return "model";
  return null;
};

/** What the run says, with `problem` when it cannot be part of a proof. */
export const reviewRun = (report, error) => {
  const { run } = report;
  const [result = {}] = listOf(run.results);
  const attempt = listOf(result.attempts)[0];
  const steps = listOf(attempt?.steps).filter(({ source }) => source?.file === TEST);
  const [target] = listOf(run.targets).filter(({ id }) => id === result.targetId);
  const problem = irregular(run, result, attempt);
  const failed = attempt?.error;
  const screen = failed ? screenOf(report, attempt) : null;
  return {
    problem,
    status: typeof result.status === "string" ? result.status : null,
    platform: result.platform,
    testSha256: String(run.project?.id).startsWith(PROJECT) ? run.project.id.slice(PROJECT.length) : null,
    configDigest: run.project?.configDigest,
    tool: { name: "e2e", version: run.runner.version, engine: target?.engine?.name, engineVersion: target?.engine?.version },
    /** The lines of the checks with `expect` on the screen that passed. A plain `expect(1).toBe(1)` is not a step. */
    passed: steps.filter(({ kind, status }) => kind === "assertion" && status === "passed").map(({ source }) => source.line),
    /** Whether the app did something before it failed, so it was there and had its code. */
    isAlive: steps.some(({ kind, status }) => ["locator", "assertion"].includes(kind) && status === "passed"),
    failure: failed
      ? {
          category: failed.category,
          code: failed.code,
          phase: failed.phase,
          line: failed.source?.file === TEST ? failed.source.line : null,
          api: steps.find(({ status, kind }) => status === "failed" && kind === "assertion")?.api ?? null,
          details: isObject(failed.details) ? failed.details : {},
          /** Null when there is no text of the screen to look at. */
          sameError: screen && screen.some((line) => namesError(line, error)),
        }
      : null,
  };
};

/** Why the run on the affected code is not the failure that was expected, or null. */
export const beforeProblem = ({ problem, status, failure, isAlive }, error) => {
  if (problem) return problem;
  if (status === "passed") return "passed";
  if (status !== "failed" || !failure) return "not-a-failure";
  if (failure.category !== "test" || failure.phase !== "body" || failure.line === null) return "setup";
  const { locator, expected } = failure.details;
  if ([locator, expected].some((text) => typeof text === "string" && namesError(text, error))) return "old-error";
  const isAssertion = failure.code === "ASSERTION_FAILED" && failure.api !== null;
  // Without its own assertion, only the error of the issue on the screen explains it. Nor does an app that did nothing.
  return failure.sameError || (isAssertion && isAlive) ? null : "other-failure";
};

/** Why the run on the fixed code does not show the expected behaviour, or null. */
export const afterProblem = ({ problem, status, passed }, before) => {
  if (problem) return problem;
  if (status !== "passed") return "failed";
  if (passed.length === 0) return "no-assertion";
  // The check that failed has to be the one that passes now. One that never got there has to have another after it.
  const { line, api } = before.failure ?? {};
  if (typeof line !== "number") return null;
  return (api ? passed.includes(line) : passed.some((other) => other >= line)) ? null : "no-assertion";
};
