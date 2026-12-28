// `pulso checkout` against a server on a local port and a temporary repository with traps: whatever runs one of them
// leaves a file in `trap`.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the traps are real files.
import { chmodSync, readdirSync, readFileSync, statSync } from "node:fs";
import { expect } from "bun:test";
import { call, ctx, failure, reset, send, server, shop, token } from "./issue-diagnostic.ts";
import { tempDir } from "./native.ts";

const CLI = new URL("../../../../packages/cli/index.js", import.meta.url).pathname;
export const REPOSITORY = "https://example.invalid/shop/checkout";

/** Git without the configuration of whoever runs the tests. */
export const git = async (dir: string, ...args: string[]) => {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: "/nonexistent",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_OPTIONAL_LOCKS: "0",
  };
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"];
  const proc = Bun.spawn(["git", ...identity, "-C", dir, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);
  return out.trim();
};

/** Every file under a folder with its contents and time, to see that nothing touched it. */
export const snapshot = (dir: string) =>
  (readdirSync(dir, { recursive: true }) as string[])
    .sort()
    .map((name) => [name, statSync(`${dir}/${name}`)] as const)
    .filter(([, stat]) => stat.isFile())
    .map(([name, stat]) => [name, stat.mtimeMs, Bun.hash(readFileSync(`${dir}/${name}`)).toString()]);

const bases: string[] = [];
/** A repository with two commits, unfinished work, and hooks and filters in every place where Git looks for them. */
export const makeRepository = async (files: Record<string, string> = {}, format = "sha1") => {
  const base = await tempDir("checkout");
  bases.push(base);
  const [dir, home, trap] = [`${base}/shop`, `${base}/home`, `${base}/trap`];
  const write = (path: string, content: string) => Bun.write(`${dir}/${path}`, content, { createPath: true });
  const commit = async (message: string) => {
    await git(dir, "add", "--all");
    await git(dir, "commit", "--quiet", "--no-verify", "--message", message);
    return git(dir, "rev-parse", "HEAD");
  };
  await Bun.$`mkdir -p ${dir} ${home} ${trap}`.quiet();
  await git(dir, "init", "--quiet", "--template=", "--initial-branch=main", `--object-format=${format}`);
  await git(dir, "remote", "add", "origin", "git@example.invalid:shop/checkout.git");
  await write("src/pay.ts", "export const total = 1;\n");
  await write("windows.txt", "one\r\ntwo\r\n");
  await write(".gitattributes", "* text=auto\n*.ts filter=trap\n*.bin filter=lfs\n");
  await write(".gitignore", "node_modules\n");
  await write("package.json", JSON.stringify({ scripts: { preinstall: `touch ${trap}/install` } }));
  for (const [path, content] of Object.entries(files)) await write(path, content);
  const released = await commit("Released");
  await write("src/pay.ts", "export const total = 2;\n");
  const latest = await commit("Later");

  const hooks = `${base}/hooks`;
  for (const [folder, name] of [
    [hooks, "global"],
    [`${dir}/.git/hooks`, "local"],
  ] as const)
    for (const hook of ["post-checkout", "reference-transaction", "post-index-change"]) {
      await Bun.write(`${folder}/${hook}`, `#!/bin/sh\ntouch "${trap}/${name}-${hook}"\n`, { createPath: true });
      chmodSync(`${folder}/${hook}`, 0o755);
    }
  const settings = [
    `[filter "trap"]\n  smudge = touch ${trap}/smudge && cat\n  clean = touch ${trap}/clean && cat\n  required = true\n`,
    `[core]\n  fsmonitor = touch ${trap}/fsmonitor && false\n`,
  ].join("");
  await Bun.write(
    `${home}/.gitconfig`,
    `${settings}  hooksPath = ${hooks}\n[uploadpack]\n  packObjectsHook = touch ${trap}/pack &&\n`,
  );
  await Bun.write(`${dir}/.git/config`, (await Bun.file(`${dir}/.git/config`).text()) + settings);
  await write("src/pay.ts", "unfinished work\n");
  await write("notes.txt", "not in any commit\n");
  return { base, dir, home, trap, released, latest, commit, write };
};
export type Repository = Awaited<ReturnType<typeof makeRepository>>;

/** A server with an app, and the CLI as a user with a token that can only read would run it. */
export const startCheckout = async () => {
  await reset();
  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => server.request(req.url.slice(new URL(req.url).origin.length), { method: req.method, headers: req.headers }),
  });
  const read = await token(["read"], [shop.id]);
  const register = async (what: "releases" | "deployments", body: Record<string, unknown>) =>
    expect((await call(`/api/apps/${shop.id}/${what}`, { method: "POST", body })).status).toBe(201);
  /** Sends an error that declares `declared`, and answers with the ID of its issue. */
  const fail = async (declared: Record<string, unknown>, fingerprint = "checkout") => {
    await send([failure({ fingerprint, type: fingerprint, ctx: { ...ctx, ...declared } })]);
    const { body } = await call(`/api/apps/${shop.id}/issues?days=30`);
    return (body.issues ?? body).find((found: { type: string }) => found.type === fingerprint).id as string;
  };
  const pulso = async (args: string[], repository: Repository) => {
    const proc = Bun.spawn(["bun", CLI, ...args], {
      cwd: repository.dir,
      env: { ...process.env, HOME: repository.home, TMPDIR: repository.base, PULSO_API_TOKEN: read },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, out, err };
  };
  const run = (args: string[], repository: Repository) => pulso(["checkout", ...args], repository);
  const target = (repository: Repository) => [
    ...["prepare", "--endpoint", `http://127.0.0.1:${http.port}`],
    ...["--app", shop.id, "--repository", repository.dir],
  ];
  const prepare = (repository: Repository, args: string[]) => run([...target(repository), "--json", ...args], repository);
  /** Stops the server and deletes the repositories. */
  const stop = async () => {
    await http.stop(true);
    await Bun.$`rm -rf ${bases}`.quiet();
  };
  return { register, fail, pulso, run, target, prepare, stop };
};
