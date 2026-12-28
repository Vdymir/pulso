// pulso reproduce: what to do to see an issue happen again in an Expo app, and a record of what came out. It prints
// commands and reads files. It never installs, builds or runs the project, and never drives a device.
import { realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { refuse } from "./checkout-source.js";
import { runCleanly } from "./ota-report.js";
import { installOf, openCase, PLATFORMS, reviewSource } from "./reproduce-case.js";
import { createRedactor, findError, frameOf, readScreenshot, readScript, readSteps, readText } from "./reproduce-evidence.js";
import { plan } from "./reproduce-plan.js";

const FORMAT = "pulso.issue-reproduction";
const VERSION = 1;
const KEEP_MS = 30 * 86_400_000;
const OUTCOMES = ["reproduced", "not-reproduced", "blocked"];
const TOOL_VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]{1,60})?$/;
/** Reproduced, but something that would prove it is missing. The same code as `ota validate`. */
const UNCONFIRMED = 3;

const COMMANDS = {
  plan: { needs: ["dir", "file"], takes: ["platform", "project", "json"] },
  record: {
    needs: ["dir", "file", "platform", "outcome", "actual", "out"],
    takes: ["project", "expected", "steps", "agent-device", "log", "screen", "screenshot", "device", "json"],
  },
};

export const reproduceUsage = (tr) =>
  [
    "pulso reproduce plan --dir CHECKOUT --file diagnostic.json [--platform ios|android --project FOLDER --json]",
    "pulso reproduce record --dir CHECKOUT --file diagnostic.json --platform ios|android --outcome reproduced|not-reproduced|blocked --actual TEXT --out NEW_FILE [--expected TEXT --steps FILE --agent-device VERSION --log FILE --screen FILE --screenshot FILE --device NAME --project FOLDER --json]",
    "  " +
      tr(
        "Works without a server. plan only prints the commands of an Expo app for you to run, and record only reads files.",
        "Funciona sin servidor. plan solo muestra los comandos de una app de Expo para que los ejecutes tú, y record solo lee archivos.",
      ),
  ].join("\n");

/** Throws the usage unless the command and its flags are complete. */
export const checkReproduce = (positionals, values, tr) => {
  const command = Object.hasOwn(COMMANDS, positionals[1] ?? "") ? COMMANDS[positionals[1]] : null;
  if (!command || positionals.length !== 2 || command.needs.some((name) => !values[name])) throw Error(reproduceUsage(tr));
  const extra = Object.keys(values).find((name) => !["lang", ...command.needs, ...command.takes].includes(name));
  if (extra)
    throw Error(tr(`reproduce ${positionals[1]} does not take --${extra}`, `reproduce ${positionals[1]} no admite --${extra}`));
  if (values.platform && !PLATFORMS.includes(values.platform))
    throw Error(tr("Expected --platform ios or android", "Se espera --platform ios o android"));
  if (positionals[1] === "plan") return;
  if (!OUTCOMES.includes(values.outcome))
    throw Error(
      tr("Expected --outcome reproduced, not-reproduced or blocked", "Se espera --outcome reproduced, not-reproduced o blocked"),
    );
  if (values.outcome !== "blocked" && !(values.expected && values.steps))
    throw Error(
      tr("Pass --expected and --steps, unless it was blocked", "Pasa --expected y --steps, salvo que quedara bloqueada"),
    );
  if (values["agent-device"] !== undefined && !(values.steps && TOOL_VERSION.test(values["agent-device"])))
    throw Error(
      tr(
        "--agent-device takes the version that recorded --steps, as in `agent-device --version`",
        "--agent-device recibe la versión que grabó --steps, como la da `agent-device --version`",
      ),
    );
};

const describe = (record, tr) => {
  const names = {
    source: tr("the code is the one of the commit", "el código es el del commit"),
    platform: tr("same platform", "misma plataforma"),
    error: tr("same error in the log", "mismo error en el registro"),
    frame: tr("same line of code", "misma línea de código"),
  };
  const marks = { pass: tr("YES", "SÍ"), fail: "NO", unknown: "?" };
  const { outcome, confirmed } = record.result;
  const verdicts = {
    reproduced: confirmed
      ? tr("Reproduced and confirmed", "Reproducida y confirmada")
      : tr("Reproduced according to you, not confirmed", "Reproducida según tú, sin confirmar"),
    "not-reproduced": tr(
      "Not reproduced with these steps, which does not prove that it is fixed",
      "No se reprodujo con estos pasos, lo que no demuestra que esté corregida",
    ),
    blocked: tr("Blocked", "Bloqueada"),
  };
  return [
    verdicts[outcome],
    ...record.checks.map(({ check, status }) => `  ${marks[status].padEnd(4)}${names[check]}`),
    ...record.source.changes.slice(0, 10).map((path) => `  ${tr("changed", "cambiado")}: ${path}`),
    ...(record.source.locked ? [] : [`  ${tr("without a lockfile", "sin lockfile")}`]),
  ];
};

const record = async ({ values, print, tr }) => {
  const { checkout, diagnostic, claim, occurrence, stackText, folder } = openCase(values, tr);
  const { source, evidence } = checkout;
  const parent = realpathSync(dirname(resolve(values.out)));
  if (parent === checkout.root || parent.startsWith(checkout.root + sep))
    throw refuse(tr("--out cannot be inside the checkout", "--out no puede estar dentro del checkout"));
  const clean = createRedactor(source);
  const { isCommit, files, changes } = await reviewSource(checkout, folder, tr);
  const isLocked = installOf(checkout, folder, files) !== null;

  const version = values["agent-device"];
  const script = version ? readScript(values.steps, clean, tr) : null;
  const { platform: recorded, device } = script?.context ?? {};
  if (recorded && recorded !== values.platform)
    throw refuse(tr(`The script was recorded on ${recorded}`, `El script se grabó en ${recorded}`));
  const log = values.log ? readText(values.log, tr) : null;
  const screen = values.screen ? readText(values.screen, tr) : null;
  const frame = frameOf(stackText, files);
  const seen = findError({ occurrence, frame, files, log, screen });
  if (values.outcome === "not-reproduced" && seen.error)
    throw refuse(tr("The log does have the error of the diagnostic", "El registro sí tiene el error del diagnóstico"));

  const declared = diagnostic.facts.release.platform;
  const status = (isKnown, isRight) => (isRight ? "pass" : isKnown ? "fail" : "unknown");
  const checks = [
    { check: "source", status: status(true, isCommit && changes.length === 0 && isLocked) },
    { check: "platform", status: status(Boolean(declared), declared === values.platform) },
    { check: "error", status: status(log !== null, seen.error) },
    { check: "frame", status: seen.frame },
  ];
  const now = Date.now();
  const { deleteAfter } = diagnostic.handling ?? {};
  const excerpt = ({ sha256, bytes, lines: all }, lines) => {
    const { text, cut } = clean.lines(lines);
    return { sha256, bytes, excerpt: text, truncated: cut || lines.length < all.length };
  };
  const result = {
    format: FORMAT,
    version: VERSION,
    createdAt: now,
    deleteAfter: Math.min(Number.isSafeInteger(deleteAfter) ? deleteAfter : Infinity, now + KEEP_MS),
    app: evidence.app,
    issue: {
      id: claim.issueId,
      occurrenceId: claim.occurrenceId,
      diagnosticSha256: readText(values.file, tr).sha256,
      error: { type: clean.text(occurrence.type, 200), message: clean.text(occurrence.message, 300), frame },
    },
    source: {
      repository: evidence.repository,
      commitSha: evidence.commitSha,
      treeSha: evidence.treeSha,
      releaseIds: evidence.releaseIds,
      project: folder || ".",
      locked: isLocked,
      changes: [...(isCommit ? [] : ["HEAD"]), ...changes.slice(0, 50).map((path) => clean.text(path, 300))],
    },
    scenario: {
      platform: values.platform,
      device: clean.text(values.device ?? device ?? "", 100) || null,
      steps: script?.steps ?? (values.steps ? readSteps(values.steps, clean, tr) : []),
      expected: values.expected ? clean.text(values.expected) : null,
      actual: clean.text(values.actual),
    },
    tool: version ? { name: "agent-device", version } : null,
    evidence: {
      log: log && excerpt(log, seen.near),
      screen: screen && excerpt(screen, screen.lines.slice(0, 200)),
      screenshot: values.screenshot ? readScreenshot(values.screenshot, tr) : null,
    },
    checks,
    result: {
      outcome: values.outcome,
      confirmed: values.outcome === "reproduced" && checks.every((check) => check.status === "pass"),
    },
  };
  const text = JSON.stringify(result, null, 2) + "\n";
  try {
    writeFileSync(join(parent, basename(resolve(values.out))), text, { flag: "wx", mode: 0o600 });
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
        "Read it before you share it: patterns do not recognize every name or secret. The log, the screen and the screenshot that you passed are not cleaned.",
        "Léelo antes de compartirlo: los patrones no reconocen todos los nombres ni secretos. El registro, la pantalla y la captura que pasaste no están limpios.",
      ),
    ]);
  if (values.outcome === "reproduced" && !result.result.confirmed) process.exitCode = UNCONFIRMED;
};

export const reproduce = ({ positionals, values, tr }) =>
  runCleanly((print) => ({ plan, record })[positionals[1]]({ values, print, tr }));
