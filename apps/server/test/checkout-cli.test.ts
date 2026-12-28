import { afterAll, beforeAll, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the CLI makes and deletes real folders.
import { existsSync, readdirSync, statSync, symlinkSync } from "node:fs";
import { git, makeRepository, REPOSITORY, type Repository, snapshot, startCheckout } from "./helpers/checkout-cli.ts";
import { call, exports, shop, UPDATE } from "./helpers/issue-diagnostic.ts";
import { shortId } from "../src/util.ts";

let cli: Awaited<ReturnType<typeof startCheckout>>;
let repo: Repository;
let issue: string;
/** The diagnostic of the issue, as it was downloaded. */
let downloaded: any;

beforeAll(async () => {
  [cli, repo] = [
    await startCheckout(),
    await makeRepository({ "model.bin": "version https://git-lfs.github.com/spec/v1\noid 1\n" }),
  ];
  await cli.register("releases", { releaseId: "shop-1", commitSha: repo.released, repository: REPOSITORY });
  await cli.register("releases", { releaseId: "shop-2", commitSha: repo.latest, repository: REPOSITORY });
  await cli.register("releases", { releaseId: "no-repository", commitSha: repo.released });
  await cli.register("deployments", {
    deploymentId: "d1",
    releaseId: "shop-1",
    environment: "production",
    targets: [{ platform: "ios", updateId: UPDATE }],
  });
  issue = await cli.fail({ releaseId: "shop-1", deploymentId: "d1", environment: "production", updateId: UPDATE });
  downloaded = (await call(`/api/apps/${shop.id}/issues/${issue}/diagnostic`)).body;
});
afterAll(() => cli.stop());

/** Writes the diagnostic with some fields changed, as someone who hands over a file could do. */
const file = async (change: (diagnostic: any) => void = () => {}) => {
  const copy = structuredClone(downloaded);
  change(copy);
  const path = `${repo.base}/${shortId()}.json`;
  await Bun.write(path, JSON.stringify(copy));
  return path;
};
const checkouts = (r = repo) => readdirSync(r.base).filter((name) => /^pulso-/.test(name));
const prepared = async (args: string[], r = repo) => {
  const { code, out, err } = await cli.prepare(r, args);
  expect(err).toBe("");
  expect(code).toBe(0);
  return JSON.parse(out);
};
const refused = async (args: string[], message: string, r = repo, code = 2) => {
  const before = checkouts(r);
  const result = await cli.prepare(r, args);
  expect(result.err).toContain(message);
  expect(result).toMatchObject({ code, out: "" });
  expect(checkouts(r)).toEqual(before);
};

describe("pulso checkout prepare", () => {
  it("copies the exact commit, runs nothing and leaves the repository as it was", async () => {
    const before = snapshot(repo.dir);
    const evidence = await prepared(["--file", await file()]);
    expect(evidence).toMatchObject({
      format: "pulso.source-checkout",
      version: 1,
      status: "ready",
      app: shop.id,
      issueId: issue,
      occurrenceId: downloaded.facts.occurrence.id,
      repository: REPOSITORY,
      commitSha: repo.released,
      treeSha: await git(repo.dir, "rev-parse", `${repo.released}^{tree}`),
      releaseIds: ["shop-1"],
      matchedBy: ["deploymentId", "releaseId", "updateId"],
      files: 6,
      notIncluded: { submodules: 0, lfsFiles: 1 },
    });
    const { source, directory } = evidence;
    expect(await Bun.file(`${source}/src/pay.ts`).text()).toBe("export const total = 1;\n");
    expect(await Bun.file(`${source}/windows.txt`).text()).toBe(
      (await git(repo.dir, "show", `${repo.released}:windows.txt`)) + "\n",
    );
    expect(existsSync(`${source}/notes.txt`)).toBe(false);
    expect(await git(source, "rev-parse", "HEAD")).toBe(repo.released);
    expect(await git(source, "remote")).toBe("");
    expect(statSync(directory).mode & 0o077).toBe(0);
    // The file can go with the results of a reproduction, so it does not say who made it or where.
    expect(await Bun.file(`${directory}/pulso-checkout.json`).text()).not.toContain(repo.base);

    expect(readdirSync(repo.trap)).toEqual([]);
    expect(snapshot(repo.dir)).toEqual(before);
    expect((await cli.run(["remove", "--dir", directory], repo)).code).toBe(0);
    expect(checkouts()).toEqual([]);
  });

  it("asks the server for the issue, in a new folder and in words", async () => {
    const reads = exports().length;
    const directory = `${repo.base}/investigation`;
    const args = ["--issue", issue, "--occurrence", downloaded.facts.occurrence.id, "--dir", directory];
    expect((await prepared(args)).directory).toEndWith("/investigation");
    expect(exports().length).toBe(reads + 1);
    await refused(args, "already exists");
    expect((await cli.run(["remove", "--dir", directory], repo)).out).toContain("Deleted");

    const { code, out } = await cli.run([...cli.target(repo), "--issue", issue, "--lang", "es"], repo);
    expect(code).toBe(0);
    for (const text of [repo.released, REPOSITORY, "(remoto origin)", "No es un sandbox", "0 submódulos"])
      expect(out).toContain(text);
    expect((await cli.run(["remove", "--dir", `${repo.base}/${checkouts()[0]}`], repo)).code).toBe(0);
  });

  it("would have run the hooks and filters of the fixture with the settings of the user", async () => {
    const other = await makeRepository();
    const env = { PATH: process.env.PATH ?? "", HOME: other.home, GIT_CONFIG_NOSYSTEM: "1" };
    await Bun.$`git clone --quiet --no-local ${other.dir} ${other.base}/normal`.env(env).quiet();
    const ran = readdirSync(other.trap);
    for (const trap of ["pack", "smudge", "global-post-checkout"]) expect(ran).toContain(trap);
  });

  it.each<[string, (d: any) => void, string]>([
    ["another format", (d) => (d.format = "other"), "not an issue diagnostic"],
    ["a later version", (d) => (d.version = 2), "not an issue diagnostic"],
    ["another app", (d) => (d.app.id = "other"), "another app"],
    ["no occurrence", (d) => (d.facts.occurrence = null), "does not describe an occurrence"],
    ["several commits", (d) => (d.facts.release.source.status = "ambiguous"), "several commits"],
    ["a conflict", (d) => (d.facts.release.source.status = "conflict"), "contradict"],
    ["a short commit", (d) => (d.facts.release.source.commitSha = "8f464cc"), "no full commit SHA"],
    ["a branch", (d) => (d.facts.release.source.commitSha = "main"), "no full commit SHA"],
    ["an option as commit", (d) => (d.facts.release.source.commitSha = "--upload-pack=touch x"), "no full commit SHA"],
    ["another commit of the repository", (d) => (d.facts.release.source.commitSha = repo.latest), "does not confirm"],
    ["another repository", (d) => (d.facts.release.source.repository = "https://evil.invalid/x"), "does not confirm"],
    ["a command as repository", (d) => (d.facts.release.source.repository = "ext::sh -c touch"), "without a single repository"],
    ["a release that disagrees", (d) => (d.facts.release.releaseId = "shop-2"), "does not confirm"],
    ["another environment", (d) => (d.facts.release.environment = "preview"), "contradicts its registered deployment"],
    [
      "IDs that nobody registered",
      (d) => Object.assign(d.facts.release, { releaseId: "..", deploymentId: "x/../../y", updateId: "z" }),
      "none of the IDs",
    ],
  ])("refuses a diagnostic with %s", async (_, change, message) => {
    await refused(["--file", await file(change)], message);
  });

  it("refuses a release without a repository, and a commit that is only inferred", async () => {
    await refused(["--issue", await cli.fail({ releaseId: "no-repository" }, "a")], "without a single repository");
    await refused(["--issue", await cli.fail({}, "b")], "the app did not say its release");
  });

  it("only trusts the root of a clone of that repository that has the commit", async () => {
    const path = await file();
    const swap = (dir: string) => ({ ...repo, dir });
    await refused(["--file", path], "not the root of a Git repository", swap(`${repo.dir}/src`));

    const clone = `${repo.base}/clone`;
    await git(repo.base, "clone", "--quiet", "--bare", "--no-tags", `file://${repo.dir}`, clone);
    await refused(["--file", path], "No remote of --repository", swap(clone));
    for (const url of ["https://example.invalid/shop/checkout-fork", "https://example.invalid.evil.invalid/shop/checkout"]) {
      await git(clone, "remote", "set-url", "origin", url);
      await refused(["--file", path], "No remote of --repository", swap(clone));
    }
    await git(clone, "remote", "set-url", "origin", "https://user:secret@example.invalid/shop/checkout.git");
    const evidence = await prepared(["--file", path], swap(clone));
    expect(evidence.commitSha).toBe(repo.released);
    expect(JSON.stringify(evidence)).not.toContain("secret");
    await cli.run(["remove", "--dir", evidence.directory], repo);

    // CI only fetches the last commit.
    const shallow = `${repo.base}/shallow`;
    await git(repo.base, "clone", "--quiet", "--depth=1", `file://${repo.dir}`, shallow);
    await git(shallow, "remote", "set-url", "origin", REPOSITORY);
    await refused(["--file", path], "does not have commit", swap(shallow));
  });

  it("works from another worktree with SHA-256 commits, and says that submodules are missing", async () => {
    const other = await makeRepository({}, "sha256");
    await git(other.dir, "update-index", "--add", "--cacheinfo", `160000,${"a".repeat(64)},vendor/lib`);
    await git(other.dir, "commit", "--quiet", "--no-verify", "--message", "Submodule");
    const commitSha = await git(other.dir, "rev-parse", "HEAD");
    const worktree = `${other.base}/worktree`;
    await git(
      other.dir,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "worktree",
      "add",
      worktree,
      other.released,
    );
    await cli.register("releases", { releaseId: "sha256", commitSha, repository: REPOSITORY });
    const args = ["--issue", await cli.fail({ releaseId: "sha256" }, "sha256")];
    const evidence = await prepared(args, { ...other, dir: worktree });
    expect(evidence).toMatchObject({ commitSha, notIncluded: { submodules: 1 } });
    expect(await git(evidence.source, "rev-parse", "HEAD")).toBe(commitSha);
  });

  it("refuses folders inside a repository", async () => {
    await refused(["--file", await file(), "--dir", `${repo.dir}/checkout`], "cannot be inside a repository");
    expect(existsSync(`${repo.dir}/checkout`)).toBe(false);
  });

  it("refuses links that lead out of the checkout, also through other links", async () => {
    for (const [name, links] of [
      ["absolute", { "etc/link": "/etc/hosts" }],
      ["chained", { "d/e/up": "../..", out: "d/e/up/../x" }],
    ] as const) {
      const other = await makeRepository({ "d/e/file": "" });
      for (const [path, target] of Object.entries(links)) {
        await Bun.$`mkdir -p ${other.dir}/etc`.quiet();
        symlinkSync(target, `${other.dir}/${path}`);
      }
      const commitSha = await other.commit("Links");
      await cli.register("releases", { releaseId: name, commitSha, repository: REPOSITORY });
      await refused(["--issue", await cli.fail({ releaseId: name }, name)], "leads out of the checkout", other);
    }
  });

  it("explains the flags that are missing or do not go together", async () => {
    await refused([], "Pass --file or --issue", repo, 1);
    await refused(["--file", "x.json", "--occurrence", "o"], "Pass --file or --issue", repo, 1);
    await refused(["--file", "x.json", "--force"], "does not take --force", repo, 1);
    await refused(["--issue", ".."], "Invalid issue ID", repo, 1);
  });
});

describe("pulso checkout verify and remove", () => {
  const verify = async (dir: string) => {
    const { code, out } = await cli.run(["verify", "--dir", dir, "--json"], repo);
    return { code, ...JSON.parse(out) };
  };

  it("sees every change without running what the checkout may have been told to run", async () => {
    const { directory, source } = await prepared(["--file", await file()]);
    expect(await verify(directory)).toMatchObject({ code: 0, unchanged: true, changes: [], ignored: 0 });

    // What code of the project could leave behind.
    await Bun.write(`${source}/node_modules/x/index.js`, "", { createPath: true });
    await Bun.$`cat ${repo.home}/.gitconfig >> ${source}/.git/config`.quiet();
    await Bun.write(`${source}/.git/info/attributes`, "* filter=trap\n");
    expect(await verify(directory)).toMatchObject({ code: 0, unchanged: true, ignored: 1 });
    await Bun.write(`${source}/src/pay.ts`, "export const total = 3;\n");
    await Bun.write(`${source}/new.ts`, "");
    expect(await verify(directory)).toMatchObject({ code: 2, unchanged: false, changes: ["src/pay.ts", "new.ts"] });

    const kept = await cli.run(["remove", "--dir", directory], repo);
    expect(kept.code).toBe(2);
    expect(kept.err).toContain("add --force");
    expect(readdirSync(repo.trap)).toEqual([]);
    expect((await cli.run(["remove", "--dir", directory, "--force"], repo)).code).toBe(0);
    expect(existsSync(directory)).toBe(false);
  });

  it("deletes only what prepare made", async () => {
    const before = snapshot(repo.dir);
    for (const dir of [repo.dir, repo.base, `${repo.base}/nothing`])
      expect((await cli.run(["remove", "--dir", dir, "--force"], repo)).err).toContain("not a checkout");

    const { directory, source } = await prepared(["--file", await file()]);
    symlinkSync(directory, `${repo.base}/link`);
    expect((await cli.run(["remove", "--dir", `${repo.base}/link`], repo)).err).toContain("not a checkout");
    await Bun.write(`${directory}/results.txt`, "mine");
    expect((await cli.run(["remove", "--dir", directory, "--force"], repo)).err).toContain("something else: results.txt");
    await Bun.file(`${directory}/results.txt`).delete();
    // A link inside is deleted, not followed.
    symlinkSync(repo.dir, `${source}/outside`);
    expect((await cli.run(["remove", "--dir", directory, "--force"], repo)).code).toBe(0);
    expect(existsSync(directory)).toBe(false);
    expect(snapshot(repo.dir)).toEqual(before);
  });
});
