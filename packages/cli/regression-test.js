// The E2E project of `pulso regression create`: a test with the steps of a confirmed reproduction, and its configuration.
// The record is untrusted. Its text only gets into the code as a string from `literal`, and what cannot be translated
// faithfully is left as an error that the test throws, so that it never passes by leaving something out.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { refuse } from "./checkout-source.js";
import { has } from "./reproduce-evidence.js";
import { GAPS } from "./reproduce-privacy.js";

/** The versions that this was tested with. */
export const E2E = { e2e: "0.26.1", "@e2e-dev/mobile": "0.13.1" };
export const CONFIG = "e2e.config.ts";
export const TEST = "tests/regression.e2e.ts";
export const PROJECT = "pulso-regression-";
export const UNFINISHED = "PULSO_UNFINISHED";
const BUNDLE_ID = /^[A-Za-z][\w-]*(?:\.[\w-]+)+$/;
const MAX_WAIT = 120_000;

/**
 * A text as a string of TypeScript, also safe inside a line comment: nothing in it can end the string or the line, or be
 * invisible.
 */
export const literal = (text) =>
  JSON.stringify(text).replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu, (char) => {
    return `\\u{${char.codePointAt(0).toString(16)}}`;
  });

export const isBundleId = (value) => typeof value === "string" && value.length <= 155 && BUNDLE_ID.test(value);

/** Whether a text lacks a part that was hidden or cut, or a variable of the script. */
const isIncomplete = (text) => text.search(GAPS) >= 0 || /\$\{\w+\}/.test(text);
/** A selector of Agent Device, and not a reference such as @e3, a coordinate or a loose text. */
const isSelector = (text) => /^(?:id|role|text|label|value)=/.test(text ?? "");
/** Whether a selector or a text looks for the error of the issue. */
export const namesError = (text, error) => has(text.replaceAll(String.raw`\"`, '"'), error.message.split("\n")[0]);

/** One step as code, or null when E2E has nothing that does the same. */
const translate = ({ action, args }, app) => {
  const [target, ...rest] = args;
  if (action === "open") {
    const flags = rest.join(" ").replace(/--platform (?:ios|android)/, "");
    return target === app && flags.trim() === "--relaunch" ? "await app.open();" : null;
  }
  if (!isSelector(target)) return null;
  const node = `device.locator(${literal(target)})`;
  if (action === "press" || action === "click") return rest.every((arg) => arg === "--settle") ? `await ${node}.tap();` : null;
  if (action === "fill") return rest.length === 1 ? `await ${node}.fill(${literal(rest[0])});` : null;
  if (action !== "wait" || rest.length > 1 || !/^\d{1,6}$/.test(rest[0] ?? "0")) return null;
  // A wait and not an `expect`: that the steps can be done is not what the test is about. Agent Device accepts several
  // nodes here, such as a text of iOS and its copy inside, and E2E only one.
  const timeout = Math.min(Number(rest[0] ?? 0) || 30_000, MAX_WAIT);
  return `await ${node}.first().waitFor({ state: "visible", timeout: ${timeout} });`;
};

/** The lines of the test, with the number of each step that is unfinished or left out. */
const linesOf = ({ scenario, issue }, app, expectText) => {
  const [pending, leftOut] = [[], []];
  const unfinished = (what, step) => {
    pending.push({ step, what });
    return [`throw new Error(${literal(`${UNFINISHED}: ${what}`)});`];
  };
  let isPast = false;
  const steps = scenario.steps.flatMap((step, index) => {
    const number = index + 1;
    if (step.text !== undefined) return unfinished(`step ${number}, written by hand: ${step.text}`, number);
    const words = [step.action, ...step.args].join(" ");
    if (isPast) return unfinished(`step ${number} came after the error: ${words}`, number);
    if (step.action === "wait" && namesError(step.args[0] ?? "", issue.error)) {
      isPast = true;
      leftOut.push(number);
      return [`// Step ${number} waited for the error of the issue, which is not what should happen.`];
    }
    if (step.args.some(isIncomplete)) return unfinished(`step ${number} has a hidden value: ${words}`, number);
    const code = translate(step, app);
    // The test always starts by opening the app.
    if (index === 0 && code === "await app.open();") return [];
    return code ? [code] : unfinished(`step ${number} has no equivalent: ${words}`, number);
  });
  const outcome = expectText
    ? [`await expect(screen.getByText(${literal(expectText)})).toBeVisible();`]
    : unfinished(`replace this line with an expect() of what should happen: ${scenario.expected}`, null);
  return {
    lines: ["await app.open();", ...steps, `// What should happen: ${literal(scenario.expected)}`, ...outcome],
    pending,
    leftOut,
  };
};

const configOf = (platform, app) => `import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mobile } from "@e2e-dev/mobile";
import type { E2EConfig } from "e2e";

// Every report has the hash of this file and of the test, so it says which test ran. \`pulso regression record\` needs it.
const hash = createHash("sha256");
for (const name of [${literal(CONFIG)}, ${literal(TEST)}])
  hash.update(name + "\\0").update(readFileSync(new URL(name, import.meta.url))).update("\\0");

export default {
  projectId: ${literal(PROJECT)} + hash.digest("hex"),
  tests: [${literal(TEST)}],
  targets: [{ name: ${literal(platform)}, engine: mobile({ platform: ${literal(platform)} }), app: { bundleId: ${literal(app)} } }],
  // A single attempt, without a model or its recordings. A retry could hide a failure.
  retries: 0,
  workers: 1,
  cache: "off",
  // Metro may still be bundling the app when the first step starts.
  actionTimeout: 60_000,
  assertionTimeout: 10_000,
  timeout: 300_000,
} satisfies E2EConfig;
`;

/** The files of the project, by name. */
export const filesOf = (reproduction, app, expectText) => {
  const { issue, source, scenario } = reproduction;
  const { lines, pending, leftOut } = linesOf(reproduction, app, expectText);
  const uses = (name) => lines.some((line) => line.includes(`${name}.`));
  const fixtures = ["app", ...["device", "screen"].filter((name) => uses(name) || (name === "screen" && !expectText))];
  const test = `import { test } from "@e2e-dev/mobile";
import { expect } from "e2e";

// Issue ${literal(issue.id)}, reproduced on commit ${source.commitSha}.
test(${literal(`issue ${issue.id} does not happen again`)}, async ({ ${fixtures.join(", ")} }) => {
${lines.map((line) => `  ${line}`).join("\n")}
});
`;
  const manifest = { name: "pulso-regression", private: true, type: "module", devDependencies: E2E };
  return {
    files: {
      [CONFIG]: configOf(scenario.platform, app),
      [TEST]: test,
      "package.json": JSON.stringify(manifest, null, 2) + "\n",
      ".gitignore": "node_modules/\n.e2e/\nbefore/\nafter/\n",
    },
    pending,
    leftOut,
  };
};

/** The test of a folder and its hash, as its configuration computes it. It throws for one that cannot be a proof. */
export const openTest = (dir, tr) => {
  const hash = createHash("sha256");
  const texts = [CONFIG, TEST].map((name) => {
    let bytes;
    try {
      bytes = readFileSync(join(dir, name));
    } catch {
      throw refuse(tr(`${dir} has no ${name}`, `${dir} no tiene ${name}`));
    }
    hash
      .update(name + "\0")
      .update(bytes)
      .update("\0");
    return bytes.toString("utf8");
  });
  if (texts[1].includes(UNFINISHED))
    throw refuse(
      tr(
        `The test is not finished: replace the lines with ${UNFINISHED}`,
        `La prueba no está terminada: sustituye las líneas con ${UNFINISHED}`,
      ),
    );
  // The hash would not include the code of other files.
  const imported = [...texts[1].matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'`]([^"'`]+)/g)].map(([, name]) => name);
  const other = imported.find((name) => !Object.hasOwn(E2E, name));
  if (other) throw refuse(tr(`The test imports something else: ${other}`, `La prueba importa algo más: ${other}`));
  return { sha256: hash.digest("hex") };
};
