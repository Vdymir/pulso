// The checkout, the diagnostic and the Expo project of a reproduction, and whether its code is still the one of the commit.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { compare, withGit } from "./checkout-git.js";
import { claimOf, readDiagnostic, refuse } from "./checkout-source.js";
import { openCheckout } from "./checkout.js";

export const PLATFORMS = ["ios", "android"];

const parse = (text) => {
  try {
    const value = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

export const jsonFile = (path) => {
  try {
    const stat = lstatSync(path);
    return stat.isFile() && stat.size < 1_000_000 ? parse(readFileSync(path, "utf8")) : null;
  } catch {
    return null;
  }
};

/** Whether package.json only has the two scripts that `expo prebuild` and `expo run` change. */
const isPrebuilt = (before, after) => {
  if (!before || !after) return false;
  const rest = ({ scripts, ...others }) =>
    JSON.stringify([others, Object.entries(scripts ?? {}).filter(([name]) => !PLATFORMS.includes(name))]);
  return (
    rest(before) === rest(after) &&
    PLATFORMS.every((name) => [before.scripts?.[name], `expo run:${name}`].includes(after.scripts?.[name]))
  );
};

/** Whether the code is the one of the commit, apart from what Expo generates when it runs. */
export const reviewSource = ({ source, evidence }, folder, tr) =>
  withGit(tr, async ({ git, scratch }) => {
    const found = compare({ git, scratch, source, commit: evidence.commitSha });
    const inProject = (name) => (folder ? `${folder}/${name}` : name);
    const generated = ["ios/", "android/", ".expo/", "expo-env.d.ts"].map(inProject);
    const manifest = inProject("package.json");
    const isExpected = (path) =>
      found.untracked.includes(path)
        ? generated.includes(path)
        : path === manifest && isPrebuilt(parse(found.read(path)), jsonFile(join(source, path)));
    const isCommit = found.atCommit && found.treeSha === evidence.treeSha;
    return { isCommit, files: found.paths, changes: found.changes.filter((path) => !isExpected(path)) };
  });

/** The checkout and the diagnostic of the same occurrence, and the Expo project in it. */
export const openCase = (values, tr) => {
  const checkout = openCheckout(values.dir, tr);
  const { source, evidence } = checkout;
  if (evidence.status !== "ready") throw refuse(tr("The checkout was not finished", "El checkout no se terminó"));
  const diagnostic = readDiagnostic(values.file, tr);
  const claim = claimOf(diagnostic, evidence.app, tr);
  const other = ["issueId", "occurrenceId", "commitSha", "repository"].find((name) => claim[name] !== evidence[name]);
  if (other)
    throw refuse(
      tr(
        `The checkout is not the one of this diagnostic: ${other} is different`,
        `El checkout no es el de este diagnóstico: ${other} es distinto`,
      ),
    );
  const { occurrence, stack } = diagnostic.facts;
  if (typeof occurrence.type !== "string" || typeof occurrence.message !== "string")
    throw refuse(tr("The diagnostic does not describe an error", "El diagnóstico no describe ningún error"));
  let project = source;
  try {
    project = realpathSync(resolve(source, values.project ?? "."));
  } catch {
    // The same answer as for a folder without a project.
  }
  const folder = relative(source, project).split(sep).join("/");
  const manifest = folder.startsWith("..") ? null : jsonFile(join(project, "package.json"));
  if (!manifest?.dependencies?.expo)
    throw refuse(
      tr(
        "There is no Expo app there. In a monorepo, pass its folder with --project",
        "Ahí no hay ninguna app de Expo. En un monorepo, pasa su carpeta con --project",
      ),
    );
  const stackText = typeof stack?.text === "string" ? stack.text : "";
  return { checkout, diagnostic, claim, occurrence, stackText, project, folder };
};

const LOCKFILES = {
  "package-lock.json": () => "npm ci",
  "bun.lock": () => "bun install --frozen-lockfile",
  "bun.lockb": () => "bun install --frozen-lockfile",
  "pnpm-lock.yaml": () => "pnpm install --frozen-lockfile",
  "yarn.lock": (text) =>
    /^# yarn lockfile v1$/m.test(text.slice(0, 500)) ? "yarn install --frozen-lockfile" : "yarn install --immutable",
};
/** How to install the versions that the commit fixed, or null when it does not say them. */
export const installOf = ({ source }, folder, files) => {
  for (const at of new Set([folder, ""]))
    for (const [name, command] of Object.entries(LOCKFILES)) {
      const path = at ? `${at}/${name}` : name;
      if (files.includes(path)) return command(name === "yarn.lock" ? readFileSync(join(source, path), "utf8") : "");
    }
  return null;
};
