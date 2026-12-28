import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { RELEASE, setUpApp } from "./helpers/ota-app.ts";
import { type CliServer, makeProject, startCli } from "./helpers/ota-cli.ts";
import { makeSigner, type Signer } from "./helpers/ota.ts";
import { tempDir } from "./helpers/native.ts";

let signer: Signer;
let cli: CliServer;
beforeAll(async () => {
  [signer, cli] = await Promise.all([makeSigner(), startCli()]);
});
afterAll(() => cli.stop());

const idOf = (out: string, platform = "ios") => new RegExp(`${platform} .*: ([0-9a-f-]{36})`).exec(out)?.[1] ?? "";
const read = async (appId: string, id: string) => (await cli.server.call(`/api/apps/${appId}/ota/updates/${id}`)).body;
/** What a build without a group receives: only what is for everyone. */
const forEveryone = (appId: string) => cli.server.idFor(appId, { "expo-runtime-version": "1.0.0-ios" });

const setUp = async () => {
  const appId = await cli.server.createOtaApp(signer);
  const project = await makeProject(appId, signer);
  const args = ["--project", project.dir, "--private-key", signer.key];
  const publish = (...extra: string[]) => cli.run("publish", appId, [...args, "--channel", "production", ...extra]);
  const change = (id: string, ...extra: string[]) => cli.run("rollout", appId, ["--update", id, ...extra]);
  const rollback = (to: string) => cli.run("rollback", appId, [...args, "--to", to]);
  return { appId, project, publish, change, rollback };
};

describe("pulso ota rollout", () => {
  it("publishes to part of the installations, grows, pauses, resumes and ends", async () => {
    const { appId, project, publish, change } = await setUp();
    const stable = idOf((await publish()).out);
    await project.setBundle("two");
    cli.writes.length = 0;
    expect((await publish("--rollout", "5", "--dry-run")).out).toContain("Would publish ios 1.0.0-ios → production (5%)");
    expect(cli.writes).toEqual([]);
    const { out, err } = await publish("--rollout", "5");
    expect(err).toBe("");
    const id = idOf(out);
    expect(out).toContain(`Published ios 1.0.0-ios → production: ${id} (gradual: 5%, active)`);
    expect(out).toContain("Published android");

    expect((await change(id, "--percentage", "25")).out).toContain(`${id} (gradual: 25%, active)`);
    expect((await change(id, "--pause")).out).toContain("Apps that already have it keep it");
    expect((await change(id, "--percentage", "50")).err).toContain("Resume it");
    expect((await change(id, "--resume")).out).toContain("(gradual: 25%, active)");
    expect(await forEveryone(appId)).toBe(stable);
    const list = await cli.run("list", appId, ["--platform", "ios"]);
    expect(list.out).toMatch(new RegExp(`^ .*${id} \\(gradual: 25%, active\\)`, "m"));
    expect(list.out).toMatch(new RegExp(`^\\* .*${stable}$`, "m"));
    expect((await change(id, "--percentage", "100")).out).toContain("(gradual: 100%, completed)");
    expect(await forEveryone(appId)).toBe(id);
    // The other platform has a rollout of its own.
    expect((await read(appId, idOf(out, "android"))).rollout).toMatchObject({ status: "active", percentage: 5 });
  }, 30_000);

  it("brings back the apps that got a cancelled update", async () => {
    const { appId, project, publish, change, rollback } = await setUp();
    const stable = idOf((await publish("--rollout", "100")).out);
    expect((await read(appId, stable)).rollout).toBeNull();
    expect((await rollback(stable)).err).toContain("already the current one");
    await project.setBundle("two");
    const id = idOf((await publish("--rollout", "50")).out);
    expect((await rollback(id)).err).toContain(`pulso ota rollout --update ${id} --percentage 100`);
    await change(id, "--cancel");
    const back = await rollback(stable);
    expect(back.out).toContain(`(rollback to ${stable})`);
    expect(await forEveryone(appId)).toBe(idOf(back.out));
  }, 30_000);

  it("does not start a second rollout, and warns when an update for everyone ends one", async () => {
    const { appId, project, publish } = await setUp();
    const id = idOf((await publish("--rollout", "5")).out);
    await project.setBundle("two");
    cli.writes.length = 0;
    expect((await publish("--rollout", "5")).err).toContain(`Finish or cancel this rollout first: ios`);
    expect(cli.writes).toEqual([]);
    const all = await publish("--platform", "ios");
    expect(all.err).toContain("Warning: this ends the rollout of ios");
    expect(all.code).toBe(0);
    expect((await read(appId, id)).rollout.status).toBe("superseded");
  }, 30_000);

  it("explains wrong usage, and never lets an older server publish to everyone", async () => {
    const { appId, publish, change } = await setUp();
    cli.writes.length = 0;
    for (const value of ["0", "101", "5.5", "x"])
      expect((await publish("--rollout", value)).err).toContain("Expected --rollout from 1 to 100");
    const id = "6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10";
    for (const flags of [[], ["--pause", "--resume"], ["--percentage", "5", "--cancel"]])
      expect((await change(id, ...flags)).err).toContain("pulso ota rollout --endpoint URL");
    expect((await change(id, "--percentage", "0")).err).toContain("Expected --percentage from 1 to 100");
    const { rollouts: _, ...older } = (await cli.server.call(`/api/apps/${appId}/ota`)).body;
    cli.answers.intercept = (path) => (path.endsWith("/ota") ? Promise.resolve(Response.json(older)) : null);
    const refused = await publish("--rollout", "5");
    cli.answers.intercept = null;
    expect(refused).toMatchObject({ code: 1, out: "" });
    expect(refused.err).toContain("does not support gradual rollouts");
    expect(cli.writes).toEqual([]);
  }, 30_000);
});

describe("pulso ota promote --rollout", () => {
  it("starts a rollout once, reports its state when repeated and does not promote unfinished ones", async () => {
    const app = await setUpApp(cli, signer);
    const artifactId = await app.artifact();
    await app.register(artifactId);
    const evidence = await app.prove(artifactId);
    await app.publish("preview");
    const { report } = await app.validate([
      ...["--release", RELEASE, "--evidence", evidence, "--private-key", signer.key, "--allow-missing", "rollback"],
    ]);
    const path = `${await tempDir("ota-report")}/report.json`;
    await Bun.write(path, JSON.stringify(report));
    const args = ["--from", "preview", "--channel", "production", "--report", path];
    const common = [...args, "--private-key", signer.key, "--project", app.project.dir];
    const deployment = ["--deployment", "9382716450", "--environment", "production"];
    const promote = (...extra: string[]) => cli.run("promote", app.appId, [...common, ...deployment, ...extra], app.token);

    expect((await promote("--rollout", "5", "--dry-run")).out).toContain("→ production (5%)");
    const first = await promote("--rollout", "5");
    expect(first).toMatchObject({ code: 0, err: "" });
    const id = idOf(first.out.slice(first.out.indexOf("Published")));
    expect(first.out).toContain(`Published ios 1.0.0-ios → production: ${id} (gradual: 5%, active)`);

    // Neither the same job nor one without the flag moves the rollout.
    cli.writes.length = 0;
    for (const extra of [["--rollout", "5"], []]) {
      const again = await promote(...extra);
      expect(again).toMatchObject({ code: 0, err: "" });
      expect(again.out).toContain(`Already published ios 1.0.0-ios → production: ${id} (gradual: 5%, active)`);
    }
    expect(cli.writes.filter((write) => write.endsWith("/updates"))).toEqual([]);
    expect((await read(app.appId, id)).rollout).toMatchObject({ percentage: 5, revision: 1 });

    await cli.run("rollout", app.appId, ["--update", id, "--cancel"], app.token);
    const cancelled = await promote("--rollout", "5");
    expect(cancelled.code).toBe(1);
    expect(cancelled.err).toContain(`it was replaced or cancelled. To return to it: pulso ota rollback --to ${id}`);

    // The source must be what its whole channel receives.
    const args2 = ["--project", app.project.dir, "--channel", "preview", "--private-key", signer.key, "--rollout", "50"];
    await cli.run("publish", app.appId, args2, app.token);
    expect((await promote()).err).toContain("Finish or cancel this rollout first");
  }, 30_000);
});
