// An Expo app as its team has it: committed, registered and with test results.
import { expect } from "bun:test";
import { tempDir } from "./native.ts";
import { type CliServer, makeProject } from "./ota-cli.ts";
import type { Signer } from "./ota.ts";

export const RELEASE = "checkout-2.4.0";

const git = (dir: string, ...args: string[]) =>
  Bun.$`git -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false -C ${dir} ${args}`.quiet().text();
/** An app with updates on, its committed project and a token that can only publish and use the registry. */
export const setUpApp = async (cli: CliServer, signer: Signer, options: Parameters<typeof makeProject>[2] = {}) => {
  const appId = await cli.server.createOtaApp(signer);
  const project = await makeProject(appId, signer, options);
  await project.write(".gitignore", "dist/\n");
  await git(project.dir, "init", "-q");
  await git(project.dir, "add", "-A");
  await git(project.dir, "commit", "-qm", "First");
  const commitSha = (await git(project.dir, "rev-parse", "HEAD")).trim();
  const body = { name: "CI", scopes: ["ota", "releases"], appIds: [appId] };
  const token = (await cli.server.call("/api/access/tokens", { method: "POST", body })).body.secret as string;
  const artifact = async () => (await cli.spawn(["artifact", "--project", project.dir])).out.trim();
  const post = async (path: string, value: unknown) => {
    const { status, body: answer } = await cli.server.call(`/api/apps/${appId}/${path}`, { method: "POST", body: value, token });
    if (status !== 201) throw new Error(JSON.stringify(answer));
  };
  const register = async (artifactId: string, sha = commitSha) => {
    await post("releases", { releaseId: RELEASE, commitSha: sha, artifacts: [{ artifactId }] });
    const targets = ["ios", "android"].map((platform) => ({ platform, buildNumber: "241", runtimeVersion: `1.0.0-${platform}` }));
    await post("deployments", { deploymentId: "store", releaseId: RELEASE, environment: "production", targets });
  };
  /** Writes the results of the three kinds of tests. Returns their folder. */
  const prove = async (artifactId: string, over: Record<string, unknown> = {}) => {
    const dir = await tempDir("ota-evidence");
    for (const kind of ["unit", "integration", "e2e"]) {
      const evidence = { kind, artifactId, commitSha, status: "passed", tests: 12, platforms: ["ios", "android"], ...over };
      await Bun.write(`${dir}/${kind}.json`, JSON.stringify(evidence));
    }
    return dir;
  };
  const args = ["--project", project.dir, "--channel", "production"];
  const validate = async (extra: string[] = [], env: Record<string, string> = {}) => {
    const result = await cli.run("validate", appId, [...args, "--json", ...extra], token, env);
    return { ...result, report: result.out ? JSON.parse(result.out) : null };
  };
  const publish = async (channel = "production") => {
    const { out, err } = await cli.run(
      "publish",
      appId,
      ["--project", project.dir, "--channel", channel, "--private-key", signer.key],
      token,
    );
    expect(err).toBe("");
    return /Published ios .*: ([0-9a-f-]{36})/.exec(out)![1]!;
  };
  return { appId, project, commitSha, token, artifact, register, prove, validate, publish };
};
