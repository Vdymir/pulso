// pulso checkout: the exact code that an issue ran on, in a disposable folder of this machine or CI job. It never
// installs, builds or runs anything of the project.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { compare, copyCommit, leaves, openTrusted, withGit } from "./checkout-git.js";
import { refuse, resolveSource } from "./checkout-source.js";
import { createApi } from "./ota-api.js";
import { COMMIT } from "./ota-evidence.js";
import { createCleaner } from "./ota-report.js";

const FORMAT = "pulso.source-checkout";
const VERSION = 1;
/** Next to the source and not in it, so the checkout has only what the commit has. */
const EVIDENCE = "pulso-checkout.json";
const SOURCE = "source";

const COMMANDS = {
  prepare: { needs: ["endpoint", "app", "repository"], takes: ["file", "issue", "occurrence", "dir", "json"] },
  verify: { local: true, needs: ["dir"], takes: ["json"] },
  remove: { local: true, needs: ["dir"], takes: ["force"] },
};
const commandOf = (positionals) => (Object.hasOwn(COMMANDS, positionals[1] ?? "") ? COMMANDS[positionals[1]] : null);

/** Whether the command works without a server. */
export const isLocalCheckout = (positionals) => commandOf(positionals)?.local === true;

export const checkoutUsage = (tr) =>
  [
    "pulso checkout prepare --endpoint URL --app ID --repository PATH --file diagnostic.json|--issue ISSUE_ID [--occurrence ID --dir NEW_DIR --json]",
    "pulso checkout verify --dir DIR [--json]",
    "pulso checkout remove --dir DIR [--force]",
    "  " +
      tr(
        "prepare requires PULSO_API_TOKEN with the read scope, and --repository is a local clone that you trust. Nothing of the project is installed or run.",
        "prepare requiere PULSO_API_TOKEN con el alcance read, y --repository es un clon local en el que confías. No se instala ni se ejecuta nada del proyecto.",
      ),
  ].join("\n");

/** Throws the usage unless the command and its flags are complete, before asking the server anything. */
export const checkCheckout = (positionals, values, tr) => {
  const command = commandOf(positionals);
  if (!command || positionals.length !== 2 || command.needs.some((name) => !values[name])) throw Error(checkoutUsage(tr));
  const extra = Object.keys(values).find((name) => !["lang", ...command.needs, ...command.takes].includes(name));
  if (extra)
    throw Error(tr(`checkout ${positionals[1]} does not take --${extra}`, `checkout ${positionals[1]} no admite --${extra}`));
  if (positionals[1] === "prepare" && (!values.file === !values.issue || (values.occurrence && !values.issue)))
    throw Error(
      tr("Pass --file or --issue, and --occurrence only with --issue", "Pasa --file o --issue, y --occurrence solo con --issue"),
    );
};

const isGitFolder = (path) => ["HEAD", "objects", "refs"].every((name) => existsSync(join(path, name)));

/** Makes the folder of the checkout, away from every repository. Only this user can open it. */
const makeFolder = (dir, commit, tr) => {
  const parent = realpathSync(dir ? dirname(resolve(dir)) : tmpdir());
  for (let at = parent; ; at = dirname(at)) {
    if (existsSync(join(at, ".git")) || isGitFolder(at))
      throw refuse(
        tr(
          `The checkout cannot be inside a repository (${at}). Pass another --dir`,
          `El checkout no puede estar dentro de un repositorio (${at}). Pasa otro --dir`,
        ),
      );
    if (dirname(at) === at) break;
  }
  if (!dir) return mkdtempSync(join(parent, `pulso-checkout-${commit.slice(0, 12)}-`));
  const root = join(parent, basename(resolve(dir)));
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw refuse(tr(`${root} already exists. Pass a new --dir`, `${root} ya existe. Pasa un --dir nuevo`));
  }
  return root;
};

const save = (root, evidence) =>
  writeFileSync(join(root, EVIDENCE), JSON.stringify({ format: FORMAT, version: VERSION, ...evidence }, null, 2) + "\n");

/** The folder of a checkout and its evidence. It throws for anything that `prepare` did not make. */
const open = (dir, tr) => {
  const path = resolve(dir);
  let evidence;
  try {
    if (lstatSync(path).isDirectory() && lstatSync(join(path, EVIDENCE)).isFile())
      evidence = JSON.parse(readFileSync(join(path, EVIDENCE), "utf8"));
  } catch {
    // The same answer for everything that is not a checkout.
  }
  const { format, version, status, commitSha } = evidence ?? {};
  const isKnown = format === FORMAT && version === VERSION && (status !== "ready" || COMMIT.test(commitSha));
  if (!isKnown) throw refuse(tr(`${path} is not a checkout of this command`, `${path} no es un checkout de este comando`));
  const root = realpathSync(path);
  return { root, source: join(root, SOURCE), evidence };
};

const prepare = async ({ values, endpoint, print, tr }) => {
  const api = createApi({ endpoint, app: values.app, base: "", scope: "read", tr });
  const claim = await resolveSource({ api, values, tr });
  const { commitSha: commit } = claim;
  await withGit(tr, async ({ git, scratch }) => {
    const trusted = openTrusted({ git, path: values.repository, expected: claim.repository, commit, tr });
    const root = makeFolder(values.dir, commit, tr);
    const source = join(root, SOURCE);
    try {
      save(root, { status: "preparing" });
      copyCommit({ git, trusted, commit, source, tr });
      const found = compare({ git, scratch, source, commit });
      const treeSha = git(["-C", trusted.root, "rev-parse", "--verify", `${commit}^{tree}`]).trim();
      if (!found.atCommit || found.treeSha !== treeSha || found.changes.length > 0 || found.ignored > 0)
        throw refuse(
          tr(
            "This disk cannot hold the files as they are in the commit, for example two names that differ only in case",
            "Este disco no puede guardar los archivos tal como están en el commit, por ejemplo dos nombres que solo difieren en mayúsculas",
          ),
        );
      const outside = found.links.find((link) => leaves(source, link));
      if (outside !== undefined)
        throw refuse(
          tr(
            `The commit has a symbolic link that leads out of the checkout: ${outside}`,
            `El commit tiene un enlace simbólico que lleva fuera del checkout: ${outside}`,
          ),
        );
      const evidence = {
        status: "ready",
        createdAt: Date.now(),
        app: values.app,
        issueId: claim.issueId,
        occurrenceId: claim.occurrenceId,
        repository: claim.repository,
        commitSha: commit,
        treeSha,
        releaseIds: claim.releaseIds,
        matchedBy: claim.matchedBy,
        files: found.files,
        notIncluded: { submodules: found.submodules, lfsFiles: found.lfsFiles },
      };
      save(root, evidence);
      if (values.json) {
        console.log(JSON.stringify({ format: FORMAT, version: VERSION, ...evidence, directory: root, source }));
        return;
      }
      print([
        `Commit ${commit}`,
        `${tr("Tree", "Árbol")} ${treeSha}`,
        `${tr("Repository", "Repositorio")} ${claim.repository} (${tr("remote", "remoto")} ${trusted.remote})`,
        `${tr("Confirmed by", "Confirmado por")} ${claim.matchedBy.join(", ")}: ${claim.releaseIds.join(", ")}`,
        `${tr("Source", "Código")} ${source}`,
        tr(
          `${found.files} files, the same as in the commit. Nothing was installed or run.`,
          `${found.files} archivos, iguales que en el commit. No se instaló ni se ejecutó nada.`,
        ),
        ...(found.submodules + found.lfsFiles > 0
          ? [
              tr(
                `Not included: ${found.submodules} submodules and the contents of ${found.lfsFiles} Git LFS files`,
                `No incluye: ${found.submodules} submódulos ni el contenido de ${found.lfsFiles} archivos de Git LFS`,
              ),
            ]
          : []),
        tr(
          "It is not a sandbox: code that you run there can reach your machine.",
          "No es un sandbox: el código que ejecutes ahí puede acceder a tu máquina.",
        ),
        `${tr("Delete it with", "Bórralo con")}: pulso checkout remove --dir ${root}`,
      ]);
    } catch (error) {
      rmSync(root, { recursive: true, force: true });
      throw error;
    }
  });
};

/** Compares a finished checkout with its commit. A damaged one counts as changed. */
const review = ({ source, evidence }, tr) =>
  withGit(tr, async ({ git, scratch }) => {
    const found = compare({ git, scratch, source, commit: evidence.commitSha });
    return { ...found, unchanged: found.atCommit && found.treeSha === evidence.treeSha && found.changes.length === 0 };
  });

const verify = async ({ values, print, tr }) => {
  const checkout = open(values.dir, tr);
  if (checkout.evidence.status !== "ready")
    throw refuse(tr("The checkout was not finished. Remove it", "El checkout no se terminó. Bórralo"));
  const { unchanged, atCommit, changes, ignored } = await review(checkout, tr);
  const { commitSha, treeSha } = checkout.evidence;
  if (values.json) console.log(JSON.stringify({ unchanged, commitSha, treeSha, atCommit, changes, ignored }));
  else
    print([
      unchanged
        ? tr(`The files are the ones of commit ${commitSha}`, `Los archivos son los del commit ${commitSha}`)
        : tr(`The checkout is not commit ${commitSha} anymore`, `El checkout ya no es el commit ${commitSha}`),
      ...(atCommit ? [] : [tr("HEAD is at another commit", "HEAD está en otro commit")]),
      ...changes.slice(0, 20).map((path) => `  ${path}`),
      ...(changes.length > 20 ? [tr(`  and ${changes.length - 20} more`, `  y ${changes.length - 20} más`)] : []),
      ...(ignored > 0
        ? [
            tr(
              `Not checked: ${ignored} files or folders that .gitignore leaves out`,
              `Sin comprobar: ${ignored} archivos o carpetas que excluye .gitignore`,
            ),
          ]
        : []),
    ]);
  if (!unchanged) process.exitCode = 2;
};

const remove = async ({ values, print, tr }) => {
  const checkout = open(values.dir, tr);
  const { root, source, evidence } = checkout;
  const other = readdirSync(root).find((name) => ![EVIDENCE, SOURCE].includes(name));
  if (other !== undefined)
    throw refuse(tr(`${root} has something else: ${other}. Move it first`, `${root} contiene algo más: ${other}. Muévelo antes`));
  // Someone may have written a fix there. One that was not finished, or was being removed, has nothing to keep.
  if (evidence.status === "ready" && !values.force) {
    const { unchanged } = await review(checkout, tr).catch(() => ({ unchanged: false }));
    if (!unchanged)
      throw refuse(
        tr(
          "The checkout has changes. Copy what you need, and add --force to delete it",
          "El checkout tiene cambios. Copia lo que necesites y añade --force para borrarlo",
        ),
      );
  }
  save(root, { status: "removing" });
  rmSync(source, { recursive: true, force: true });
  rmSync(join(root, EVIDENCE));
  rmdirSync(root);
  print([tr(`Deleted ${root}`, `Se borró ${root}`)]);
};

export const checkout = async ({ positionals, values, endpoint, tr }) => {
  // File names, remotes and the server write part of the text.
  const clean = createCleaner(process.env);
  const print = (lines) => {
    for (const line of lines) console.log((line.startsWith("  ") ? "  " : "") + clean(line));
  };
  try {
    await { prepare, verify, remove }[positionals[1]]({ values, endpoint, print, tr });
  } catch (error) {
    throw Object.assign(Error(clean(error.message)), { exitCode: error.exitCode });
  }
};
