// pulso regression: a test in E2E from a confirmed reproduction, and a record of whether it proves a fix. It writes and
// reads files. It never installs or runs E2E, the app or the test, and never drives a device.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { refuse } from "./checkout-source.js";
import { COMMIT } from "./ota-evidence.js";
import { runCleanly } from "./ota-report.js";
import { quote } from "./reproduce-plan.js";
import { record } from "./regression-record.js";
import { readReproduction } from "./regression-source.js";
import { filesOf, isBundleId, namesError, TEST, UNFINISHED } from "./regression-test.js";

const COMMANDS = {
  create: { needs: ["file", "out"], takes: ["bundle-id", "expect-text", "json"] },
  record: { needs: ["dir", "file", "kit", "before", "after", "fixed", "commit", "out"], takes: ["json"] },
};

export const regressionUsage = (tr) =>
  [
    "pulso regression create --file reproduction.json --out NEW_DIR [--expect-text TEXT --bundle-id ID --json]",
    "pulso regression record --dir CHECKOUT --file reproduction.json --kit DIR --before REPORT --after REPORT --fixed CLONE --commit FULL_SHA --out NEW_FILE [--json]",
    "  " +
      tr(
        "Works without a server. create writes a test for E2E that you install and run, and record only reads files.",
        "Funciona sin servidor. create escribe una prueba para E2E, que instalas y ejecutas tú, y record solo lee archivos.",
      ),
  ].join("\n");

/** Throws the usage unless the command and its flags are complete. */
export const checkRegression = (positionals, values, tr) => {
  const command = Object.hasOwn(COMMANDS, positionals[1] ?? "") ? COMMANDS[positionals[1]] : null;
  if (!command || positionals.length !== 2 || command.needs.some((name) => !values[name])) throw Error(regressionUsage(tr));
  const extra = Object.keys(values).find((name) => !["lang", ...command.needs, ...command.takes].includes(name));
  if (extra)
    throw Error(tr(`regression ${positionals[1]} does not take --${extra}`, `regression ${positionals[1]} no admite --${extra}`));
  if (values.commit && !COMMIT.test(values.commit))
    throw Error(tr("--commit takes the full SHA of the fixed code", "--commit recibe el SHA completo del código corregido"));
  if (values["bundle-id"] !== undefined && !isBundleId(values["bundle-id"]))
    throw Error(tr("Expected --bundle-id like com.example.shop", "Se espera --bundle-id como com.example.shop"));
  const text = values["expect-text"];
  if (text !== undefined && (text.trim() === "" || text.length > 300 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)))
    throw Error(tr("--expect-text takes one line of the screen", "--expect-text recibe una línea de la pantalla"));
};

const isName = (value) => typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ()._-]{0,99}$/u.test(value);

const create = async ({ values, print, tr }) => {
  const { reproduction } = readReproduction(values.file, tr);
  const { scenario, issue } = reproduction;
  const opened = scenario.steps.find(({ action }) => action === "open")?.args[0];
  const app = values["bundle-id"] ?? opened;
  if (!isBundleId(app))
    throw refuse(
      tr("The steps do not say which app to open. Pass --bundle-id", "Los pasos no dicen qué app abrir. Pasa --bundle-id"),
    );
  const text = values["expect-text"];
  if (text && namesError(text, issue.error))
    throw refuse(tr("--expect-text is the error, not what should happen", "--expect-text es el error, no lo que debería pasar"));
  const { files, pending, leftOut } = filesOf(reproduction, app, text);
  const dir = join(realpathSync(dirname(resolve(values.out))), basename(resolve(values.out)));
  try {
    mkdirSync(dir);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw refuse(tr(`${dir} already exists. Pass a new --out`, `${dir} ya existe. Pasa un --out nuevo`));
  }
  mkdirSync(join(dir, "tests"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content, { flag: "wx" });

  // Without a device, E2E takes any that is on, also one that somebody else is using.
  const device = quote(`--device=${reproduction.tool && isName(scenario.device) ? scenario.device : "DEVICE"}`);
  const run = (side) => `cd ${quote(dir)} && E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 npx e2e run ${device} --output ${side}`;
  const commands = { install: `cd ${quote(dir)} && npm install`, before: run("before"), after: run("after") };
  if (values.json) {
    console.log(JSON.stringify({ directory: dir, test: TEST, platform: scenario.platform, pending, leftOut, commands }));
    return;
  }
  print([
    `${tr("Test", "Prueba")} ${join(dir, TEST)}`,
    ...(leftOut.length > 0
      ? [
          tr(
            `Left out: step ${leftOut.join(", ")}, which waited for the error`,
            `Fuera de la prueba: el paso ${leftOut.join(", ")}, que esperaba el error`,
          ),
        ]
      : []),
    ...(pending.length > 0
      ? [
          tr(
            `To finish in the lines with ${UNFINISHED}. Until then, it fails:`,
            `Por terminar en las líneas con ${UNFINISHED}. Mientras tanto, falla:`,
          ),
          ...pending.map(({ what }) => `  ${what}`),
        ]
      : []),
  ]);
  const titles = {
    install: tr("Install E2E in that folder", "Instala E2E en esa carpeta"),
    before: tr(
      "With the app of the affected commit running, it has to fail",
      "Con la app del commit afectado abierta, tiene que fallar",
    ),
    after: tr(
      "With the app of the fixed commit running, it has to pass",
      "Con la app del commit corregido abierta, tiene que pasar",
    ),
  };
  // As they are, to copy them. They only have a path of this machine and the name of the device, which was checked.
  for (const [index, [name, command]] of Object.entries(commands).entries())
    console.log(`\n${index + 1}. ${titles[name]}\n  ${command}`);
  print([
    "",
    tr(
      "Nothing was installed or run. E2E sends usage data unless those variables turn it off.",
      "No se instaló ni se ejecutó nada. E2E envía datos de uso salvo que esas variables lo desactiven.",
    ),
  ]);
};

export const regression = ({ positionals, values, tr }) =>
  runCleanly((print) => ({ create, record })[positionals[1]]({ values, print, tr }));
