// Git for `pulso checkout`. It reads the trusted repository without changing it, and runs nothing that a repository or
// the configuration of the user could add: hooks, filters, file monitors, credential helpers or remote transports.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { refuse } from "./checkout-source.js";

/** The first version that reads GIT_CONFIG_GLOBAL. An older one would use the configuration of the user. */
const MIN_VERSION = [2, 32];
const KEPT_ENV = ["PATH", "Path", "SystemRoot", "TMPDIR", "TEMP", "TMP", "DEVELOPER_DIR"];
const CONFIG = `[core]
  hooksPath = /dev/null
  attributesFile = /dev/null
  excludesFile = /dev/null
  fsmonitor = false
  autocrlf = false
  protectHFS = true
  protectNTFS = true
[gc]
  auto = 0
[maintenance]
  auto = false
[uploadpack]
  allowAnySHA1InWant = true
`;
/** Files keep the bytes of the commit. This wins over every .gitattributes, so no filter can be asked for. */
const ATTRIBUTES = "* -text -eol -ident -filter -working-tree-encoding\n";
const LFS_POINTER = "^version https://git-lfs.github.com/spec/v1$";

/** Calls `work` with an isolated Git and a temporary folder for it, which is deleted at the end. */
export const withGit = async (tr, work) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "pulso-git-")));
  const config = join(scratch, "gitconfig");
  const base = {
    ...Object.fromEntries(KEPT_ENV.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
    LC_ALL: "C",
    HOME: scratch,
    USERPROFILE: scratch,
    XDG_CONFIG_HOME: scratch,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    // Objects missing from a partial clone are an error instead of a download, also in versions without the second one.
    GIT_ALLOW_PROTOCOL: "file",
    GIT_NO_LAZY_FETCH: "1",
    // A replacement would show other contents under the same SHA.
    GIT_NO_REPLACE_OBJECTS: "1",
  };
  /** Runs Git without a shell. `accepts` are the exit codes that are an answer and not a failure. */
  const git = (args, { env = {}, accepts = [0] } = {}) => {
    const done = spawnSync("git", args, {
      cwd: scratch,
      env: { ...base, ...env },
      encoding: "utf8",
      maxBuffer: 512_000_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (done.error?.code === "ENOENT") throw Error(tr("Install Git to use this command", "Instala Git para usar este comando"));
    if (done.error) throw done.error;
    if (!accepts.includes(done.status))
      throw Error(
        `git ${args.find((arg) => /^[a-z]+(?:-[a-z]+)*$/.test(arg))}: ${done.stderr.trim() || done.signal || done.status}`,
      );
    return done.stdout;
  };
  try {
    writeFileSync(config, CONFIG);
    const version = /(\d+)\.(\d+)/
      .exec(git(["version"]))
      ?.slice(1)
      .map(Number) ?? [0, 0];
    if (version[0] < MIN_VERSION[0] || (version[0] === MIN_VERSION[0] && version[1] < MIN_VERSION[1]))
      throw Error(tr("Git 2.32 or newer is needed", "Se necesita Git 2.32 o posterior"));
    // The folders of other owners that the user already accepted are the one setting that is kept.
    for (const scope of ["--system", "--global"]) {
      const read = spawnSync("git", ["config", scope, "--null", "--get-all", "safe.directory"], {
        cwd: scratch,
        encoding: "utf8",
      });
      for (const folder of (read.stdout ?? "").split("\0").slice(0, -1))
        git(["config", "--file", config, "--add", "safe.directory", folder]);
    }
    return await work({ git, scratch });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

/** Host and path of a Git URL over HTTPS or SSH, or null. It never returns the user or the password that it may have. */
const placeOf = (raw) => {
  const scp = /^(?:[^/@:\s]+@)?([^/@:\s]+):(?!\/\/)(.+)$/.exec(raw);
  let url;
  try {
    url = new URL(scp ? `ssh://${scp[1]}/${scp[2].replace(/^\/+/, "")}` : raw);
  } catch {
    return null;
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  if (!["https:", "ssh:"].includes(url.protocol) || !url.hostname || path === "") return null;
  // The port of SSH says nothing about the one of HTTPS.
  return { host: (url.protocol === "https:" ? url.host : url.hostname).toLowerCase(), path };
};

/** Opens the repository that the user trusts, and checks that it is a clone of `expected` and has the whole commit. */
export const openTrusted = ({ git, path, expected, commit, tr }) => {
  let root;
  let format;
  try {
    root = realpathSync(path);
    // Without looking in the folders above: the trusted repository is the one that was named.
    const env = { GIT_CEILING_DIRECTORIES: dirname(root) };
    format = git(["-C", root, "rev-parse", "--show-object-format"], { env }).trim();
  } catch (error) {
    throw refuse(
      tr("--repository is not the root of a Git repository", "--repository no es la raíz de un repositorio Git") +
        `: ${error.message}`,
    );
  }
  const place = placeOf(expected);
  const isExpected = (url) => {
    const other = placeOf(url);
    return place !== null && other !== null && other.host === place.host && other.path === place.path;
  };
  const listed = git(["-C", root, "config", "--local", "--null", "--get-regexp", String.raw`^remote\..*\.url$`], {
    accepts: [0, 1],
  });
  const remote = listed
    .split("\0")
    .map((entry) => [entry.slice(0, entry.indexOf("\n")), entry.slice(entry.indexOf("\n") + 1)])
    .find(([, url]) => isExpected(url));
  if (!remote)
    throw refuse(
      tr(
        `No remote of --repository is ${expected}, the repository of the release`,
        `Ningún remoto de --repository es ${expected}, el repositorio de la versión`,
      ),
    );
  // A tag or an abbreviation would also be found, but it would not be this commit.
  const isCommit =
    git(["-C", root, "rev-parse", "--verify", "--quiet", commit], { accepts: [0, 1, 128] }).trim() === commit &&
    git(["-C", root, "cat-file", "-t", commit], { accepts: [0, 1, 128] }).trim() === "commit";
  if (!isCommit)
    throw refuse(
      tr(
        `--repository does not have commit ${commit}. Fetch it there yourself and try again`,
        `--repository no tiene el commit ${commit}. Tráelo tú con git fetch y vuelve a intentarlo`,
      ),
    );
  return { root, format, remote: remote[0].slice("remote.".length, -".url".length) };
};

const writeAttributes = (gitDir) => {
  mkdirSync(join(gitDir, "info"), { recursive: true });
  writeFileSync(join(gitDir, "info", "attributes"), ATTRIBUTES);
};

/** Copies one commit from the trusted repository to a new one in `source`, without its history, remotes or settings. */
export const copyCommit = ({ git, trusted, commit, source, tr }) => {
  git(["init", "--quiet", "--template=", `--object-format=${trusted.format}`, source]);
  writeAttributes(join(source, ".git"));
  // Also for whoever works there later with their own configuration.
  for (const [key, value] of [
    ["core.hooksPath", "/dev/null"],
    ["core.fsmonitor", "false"],
    ["core.autocrlf", "false"],
  ])
    git(["-C", source, "config", key, value]);
  try {
    const flags = ["--depth=1", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--no-auto-maintenance"];
    git(["-C", source, "fetch", "--quiet", ...flags, trusted.root, commit]);
  } catch (error) {
    throw refuse(
      tr(
        "The commit could not be copied. A partial clone may lack some of its files",
        "No se pudo copiar el commit. A un clon parcial le pueden faltar archivos",
      ) + `: ${error.message}`,
    );
  }
  git(["-C", source, "checkout", "--quiet", "--detach", commit]);
};

/**
 * Compares the files of a checkout with its commit. Code that ran there may have changed its Git settings, so it uses
 * new ones, and takes only the objects from the checkout.
 */
export const compare = ({ git, scratch, source, commit }) => {
  const own = join(mkdtempSync(join(scratch, "compare-")), "repository");
  git(["init", "--quiet", "--template=", `--object-format=${commit.length === 64 ? "sha256" : "sha1"}`, own]);
  const gitDir = join(own, ".git");
  writeAttributes(gitDir);
  // What the disk of the checkout supports, which `git init` found out.
  const disk = ["filemode", "symlinks", "ignorecase", "precomposeunicode"].flatMap((name) => {
    const args = ["config", "--file", join(source, ".git", "config"), "--no-includes", "--type=bool", `core.${name}`];
    const value = git(args, { accepts: [0, 1] }).trim();
    return value ? ["-c", `core.${name}=${value}`] : [];
  });
  const env = { GIT_DIR: gitDir, GIT_WORK_TREE: source, GIT_OBJECT_DIRECTORY: join(source, ".git", "objects") };
  const inside = (args, accepts) => git([...disk, "-C", source, ...args], { env, ...(accepts ? { accepts } : {}) });
  inside(["update-ref", "--no-deref", "HEAD", commit]);
  inside(["read-tree", commit]);
  const status = inside(["status", "--porcelain=v1", "-z", "--no-renames", "--ignore-submodules=all", "--ignored"])
    .split("\0")
    .filter(Boolean);
  const entries = inside(["ls-files", "--stage", "-z"])
    .split("\0")
    .filter(Boolean)
    .map((entry) => ({ mode: entry.slice(0, 6), path: entry.slice(entry.indexOf("\t") + 1) }));
  const head = git(["--git-dir", join(source, ".git"), "rev-parse", "--verify", "--quiet", "HEAD"], { accepts: [0, 1, 128] });
  const withMode = (mode) => entries.filter((entry) => entry.mode === mode).map(({ path }) => path);
  return {
    treeSha: inside(["rev-parse", "--verify", `${commit}^{tree}`]).trim(),
    /** Whether HEAD is still the commit. */
    atCommit: head.trim() === commit,
    changes: status.filter((line) => !line.startsWith("!!")).map((line) => line.slice(3)),
    /** Those of `changes` that the commit does not have. */
    untracked: status.filter((line) => line.startsWith("??")).map((line) => line.slice(3)),
    /** Files and folders that .gitignore leaves out, such as dependencies. */
    ignored: status.filter((line) => line.startsWith("!!")).length,
    files: entries.length - withMode("160000").length,
    paths: entries.map(({ path }) => path),
    /** A file as it is in the commit. */
    read: (path) => inside(["cat-file", "blob", `${commit}:${path}`]),
    links: withMode("120000"),
    submodules: withMode("160000").length,
    lfsFiles: inside(["grep", "--cached", "-lz", "-e", LFS_POINTER], [0, 1]).split("\0").filter(Boolean).length,
  };
};

/** Whether a symbolic link leads out of `root`, following the links on its way, also when nothing is there. */
export const leaves = (root, link) => {
  const pending = link.split("/");
  const at = [];
  let followed = 0;
  while (pending.length > 0) {
    const part = pending.shift();
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (at.length === 0) return true;
      at.pop();
      continue;
    }
    at.push(part);
    let target;
    try {
      target = readlinkSync(join(root, ...at));
    } catch {
      continue;
    }
    if (isAbsolute(target)) return true;
    // A loop leads nowhere.
    if (++followed > 100) return false;
    at.pop();
    pending.unshift(...target.split(process.platform === "win32" ? /[\\/]/ : "/"));
  }
  return false;
};
