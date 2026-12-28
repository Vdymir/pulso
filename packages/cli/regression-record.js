// pulso regression record: whether the same test failed on the affected code and passed on the fixed one.
import { realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { openTrusted, withGit } from "./checkout-git.js";
import { refuse } from "./checkout-source.js";
import { openCheckout } from "./checkout.js";
import { installOf, reviewSource } from "./reproduce-case.js";
import { createRedactor } from "./reproduce-evidence.js";
import { afterProblem, beforeProblem, readReport, reviewRun } from "./regression-report.js";
import { readReproduction } from "./regression-source.js";
import { openTest, TEST } from "./regression-test.js";

const KEEP_MS = 30 * 86_400_000;
/** Recorded, but it does not prove the fix. The same code as `reproduce record`. */
const UNPROVEN = 3;
/** What nobody can see in these files, so it is only what the operator says. */
const DECLARED = ["the app of each run was built from its commit", "the reports were not edited"];

/** The affected code, which has to be the checkout of the reproduction. */
const openAffected = (dir, { app, issue, source }, tr) => {
  const checkout = openCheckout(dir, tr);
  const { evidence } = checkout;
  if (evidence.status !== "ready") throw refuse(tr("The checkout was not finished", "El checkout no se terminó"));
  const pairs = {
    app: [app, evidence.app],
    issueId: [issue.id, evidence.issueId],
    occurrenceId: [issue.occurrenceId, evidence.occurrenceId],
    commitSha: [source.commitSha, evidence.commitSha],
    treeSha: [source.treeSha, evidence.treeSha],
    repository: [source.repository, evidence.repository],
  };
  const other = Object.keys(pairs).find((name) => pairs[name][0] !== pairs[name][1]);
  if (other)
    throw refuse(
      tr(
        `The checkout is not the one of this reproduction: ${other} is different`,
        `El checkout no es el de esta reproducción: ${other} es distinto`,
      ),
    );
  return checkout;
};

/** The fixed code: a clone of the same repository that has the commit, and its tree. */
const openFixed = (values, { source }, tr) =>
  withGit(tr, async ({ git }) => {
    const { commit } = values;
    if (commit === source.commitSha)
      throw refuse(tr("The fixed commit is the affected one", "El commit corregido es el mismo que el afectado"));
    const { root } = openTrusted({ git, path: values.fixed, expected: source.repository, commit, tr });
    const treeSha = git(["-C", root, "rev-parse", "--verify", `${commit}^{tree}`]).trim();
    if (treeSha === source.treeSha)
      throw refuse(tr("The fixed commit has the same files", "El commit corregido tiene los mismos archivos"));
    if (git(["-C", root, "rev-parse", "--git-dir"]).trim() !== ".git")
      throw refuse(tr("Pass a clone in --fixed, not a worktree", "Pasa un clon en --fixed, no un worktree"));
    return { source: root, evidence: { commitSha: commit, treeSha } };
  });

const sourceProblem = async (code, project, tr) => {
  const folder = project === "." ? "" : project;
  const { isCommit, files, changes } = await reviewSource(code, folder, tr);
  if (!isCommit) return { problem: "other-commit", changes };
  if (changes.length > 0) return { problem: "changed", changes };
  return { problem: installOf(code, folder, files) === null ? "no-lockfile" : null, changes };
};

const REASONS = (tr) => ({
  "other-commit": tr("HEAD is at another commit", "HEAD está en otro commit"),
  changed: tr("the files have changes", "los archivos tienen cambios"),
  "no-lockfile": tr("the commit has no lockfile", "el commit no tiene lockfile"),
  "other-test": tr(
    "a report is of another version of the test or its configuration",
    "un informe es de otra versión de la prueba o de su configuración",
  ),
  "other-tool": tr("the versions of E2E are different", "las versiones de E2E son distintas"),
  "same-run": tr("both reports are of the same run", "los dos informes son de la misma ejecución"),
  "other-platform": tr("a run was on another platform", "una ejecución fue en otra plataforma"),
  partial: tr("it is not a complete run of this test alone", "no es una ejecución completa solo de esta prueba"),
  "run-error": tr("E2E could not finish the run cleanly", "E2E no pudo terminar bien la ejecución"),
  skipped: tr("the test was skipped", "la prueba se omitió"),
  retried: tr("the test was tried more than once", "la prueba se intentó más de una vez"),
  "expected-failure": tr("the test is marked to fail", "la prueba está marcada para fallar"),
  model: tr("the test used a model", "la prueba usó un modelo"),
  passed: tr("the test passed", "la prueba pasó"),
  "not-a-failure": tr("the test did not finish", "la prueba no terminó"),
  setup: tr("it failed before or outside the steps of the test", "falló antes o fuera de los pasos de la prueba"),
  "old-error": tr(
    "the test looks for the error, not for what should happen",
    "la prueba busca el error, no lo que debería pasar",
  ),
  "other-failure": tr(
    "something else failed, not the assertion or the error of the issue",
    "falló otra cosa, no la aserción ni el error de la incidencia",
  ),
  failed: tr("the test did not pass", "la prueba no pasó"),
  "no-assertion": tr(
    "no expect() on the screen checks what failed before",
    "ningún expect() sobre la pantalla comprueba lo que falló antes",
  ),
});

const describe = (record, tr) => {
  const names = {
    "affected-source": tr("the affected code is the one of its commit", "el código afectado es el de su commit"),
    "fixed-source": tr("the fixed code is the one of its commit", "el código corregido es el de su commit"),
    test: tr(
      "same test, configuration and tools in both runs",
      "misma prueba, configuración y herramientas en las dos ejecuciones",
    ),
    platform: tr("same platform as the reproduction", "misma plataforma que la reproducción"),
    before: tr("it failed on the affected code because of the issue", "falló con el código afectado por la incidencia"),
    after: tr("it passed on the fixed code", "pasó con el código corregido"),
  };
  const reasons = REASONS(tr);
  return [
    record.result.proven
      ? tr(
          "Proven: the test fails without the fix and passes with it",
          "Demostrado: la prueba falla sin la corrección y pasa con ella",
        )
      : tr("Not proven", "Sin demostrar"),
    ...record.checks.map(
      ({ check, status, reason }) =>
        `  ${(status === "pass" ? tr("YES", "SÍ") : "NO").padEnd(4)}${names[check]}${reason ? `: ${reasons[reason]}` : ""}`,
    ),
    tr(
      "Only you can know: that the app of each run was built from its commit, and that nobody edited the reports.",
      "Solo tú puedes saberlo: que la app de cada ejecución se compiló desde su commit y que nadie editó los informes.",
    ),
  ];
};

export const record = async ({ values, print, tr }) => {
  const { reproduction, sha256: reproductionSha256 } = readReproduction(values.file, tr);
  const { app, issue, source, scenario } = reproduction;
  const affected = openAffected(values.dir, reproduction, tr);
  const fixed = await openFixed(values, reproduction, tr);
  const parent = realpathSync(dirname(resolve(values.out)));
  for (const folder of [affected.root, fixed.source])
    if (parent === folder || parent.startsWith(folder + sep))
      throw refuse(tr("--out cannot be inside the code", "--out no puede estar dentro del código"));
  const test = openTest(values.kit, tr);
  const reports = [readReport(values.before, tr), readReport(values.after, tr)];
  const [before, after] = reports.map((report) => reviewRun(report, issue.error));
  const [affectedSource, fixedSource] = await Promise.all([
    sourceProblem(affected, source.project, tr),
    sourceProblem(fixed, source.project, tr),
  ]);

  const testProblem = () => {
    if (reports[0].run.id === reports[1].run.id) return "same-run";
    if ([before, after].some(({ testSha256 }) => testSha256 !== test.sha256)) return "other-test";
    if (typeof before.configDigest !== "string" || before.configDigest !== after.configDigest) return "other-test";
    return JSON.stringify(before.tool) === JSON.stringify(after.tool) ? null : "other-tool";
  };
  const isPlatform = [before, after].every(({ platform }) => platform === scenario.platform);
  const check = (name, reason) => ({ check: name, status: reason ? "fail" : "pass", ...(reason ? { reason } : {}) });
  const checks = [
    check("affected-source", affectedSource.problem),
    check("fixed-source", fixedSource.problem),
    check("test", testProblem()),
    check("platform", isPlatform ? null : "other-platform"),
    check("before", beforeProblem(before, issue.error)),
    check("after", afterProblem(after, before)),
  ];

  const now = Date.now();
  const clean = createRedactor(affected.source);
  const text = (value, max = 300) => (typeof value === "string" ? clean.text(value, max) : null);
  const time = (value) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? Date.parse(value) : null);
  /** An ID or a hash, which the patterns would hide, only when it is one. */
  const id = (value) =>
    typeof value === "string" && /^(?:[0-9a-f]{64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(value) ? value : null;
  const runOf = ({ sha256, run }, { status }) => ({
    id: id(run.id),
    reportSha256: sha256,
    startedAt: time(run.startedAt),
    finishedAt: time(run.finishedAt),
    status: text(status, 40),
  });
  const codeOf = ({ evidence }, { changes }) => ({
    commitSha: evidence.commitSha,
    treeSha: evidence.treeSha,
    changes: changes.slice(0, 50).map((path) => clean.text(path, 300)),
  });
  const { failure } = before;
  const { deleteAfter } = reproduction;
  const result = {
    format: "pulso.issue-regression",
    version: 1,
    createdAt: now,
    deleteAfter: Math.min(Number.isSafeInteger(deleteAfter) ? deleteAfter : Infinity, now + KEEP_MS),
    app,
    issue: { id: issue.id, occurrenceId: issue.occurrenceId, diagnosticSha256: issue.diagnosticSha256, reproductionSha256 },
    repository: source.repository,
    project: source.project,
    platform: scenario.platform,
    test: { file: TEST, sha256: test.sha256, configDigest: id(before.configDigest) },
    tool: Object.fromEntries(Object.entries(before.tool).map(([name, value]) => [name, text(value, 60)])),
    before: {
      ...codeOf(affected, affectedSource),
      run: runOf(reports[0], before),
      failure: failure && {
        code: text(failure.code, 100),
        line: Number.isSafeInteger(failure.line) ? failure.line : null,
        locator: text(failure.details.locator),
        expected: text(failure.details.expected),
        observed: text(failure.details.observed),
        /** Whether the error of the issue was on the screen, or null when nothing says it. */
        sameError: failure.sameError,
      },
    },
    after: { ...codeOf(fixed, fixedSource), run: runOf(reports[1], after), assertions: after.passed.length },
    checks,
    declared: DECLARED,
    result: { proven: checks.every(({ status }) => status === "pass") },
  };
  try {
    const out = join(parent, basename(resolve(values.out)));
    writeFileSync(out, JSON.stringify(result, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw refuse(tr(`${values.out} already exists`, `${values.out} ya existe`));
  }
  if (values.json) console.log(JSON.stringify(result));
  else
    print([
      ...describe(result, tr),
      `${tr("Saved in", "Guardado en")} ${values.out}`,
      tr(
        "It does not say that the issue is fixed in production. The screenshots and traces of E2E are not in the record and are not cleaned.",
        "No dice que la incidencia esté corregida en producción. Las capturas y trazas de E2E no están en el registro ni están limpias.",
      ),
    ]);
  if (!result.result.proven) process.exitCode = UNPROVEN;
};
