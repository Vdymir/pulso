// The script and the workflow of examples/expo-ota that take the next step of a rollout after an approval.
import { afterEach, expect, it } from "bun:test";
import { ADMIN } from "./helpers/ota.ts";
import { DAY, FEW, rollout } from "./helpers/release-recommendation.ts";
import { tempDir } from "./helpers/native.ts";

const EXAMPLE = new URL("../../../examples/expo-ota/", import.meta.url).pathname;
const servers: { stop: (force: boolean) => unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) void server.stop(true);
});

/** A rollout that began three days ago, served on a local port, and the script as the workflow runs it. */
const reviewing = async (crash: number, before = 0, settings: object = FEW) => {
  const r = await rollout();
  await r.settings(settings);
  await r.seen(r.stable, "a", 120, { crash: before });
  await r.seen(r.candidate, "b", 120, { crash });
  const methods = new Set<string>();
  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      methods.add(req.method);
      const { pathname, search } = new URL(req.url);
      return r.app.request(pathname + search, { method: req.method, headers: req.headers });
    },
  });
  servers.push(http);
  const { body } = await r.call("/api/access/tokens", {
    method: "POST",
    body: { name: "Review", scopes: ["read"], appIds: [r.appId] },
  });
  const file = `${await tempDir("ota-review")}/review.json`;
  const run = async (...args: string[]) => {
    const proc = Bun.spawn(["bun", `${EXAMPLE}scripts/ota-review.mjs`, ...args], {
      env: {
        PATH: process.env.PATH,
        PULSO_ENDPOINT: `http://127.0.0.1:${http.port}/`,
        PULSO_APP: r.appId,
        PULSO_API_TOKEN: body.secret,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { out, err, code };
  };
  const review = async () => {
    const { out, err, code } = await run(r.candidate);
    expect(code).toBe(0);
    await Bun.write(file, out);
    return { review: JSON.parse(out), summary: err };
  };
  const change = (over: object) =>
    r.call(`${r.base}/ota/updates/${r.candidate}/rollout`, { method: "PUT", body: over, token: ADMIN });
  return { ...r, methods, run, review, change, recheck: () => run(r.candidate, file) };
};

it("prepares a rollback and refuses it when the rollout changed after the approval", async () => {
  const r = await reviewing(40);
  const before = r.otaState();
  const { review, summary } = await r.review();
  expect(review).toEqual({
    updateId: r.candidate,
    action: "consider_rollback",
    step: "rollback",
    status: "active",
    percentage: 50,
    revision: 1,
    rollbackTo: r.stable,
  });
  expect(summary).toContain("**consider_rollback** (signal crashes harm)");
  expect((await r.recheck()).code).toBe(0);
  expect(r.otaState()).toBe(before);
  expect([...r.methods]).toEqual(["GET"]);
  await r.change({ revision: 1, status: "paused" });
  const refused = await r.recheck();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("This is not what was approved");
});

it("raises only when Pulso recommends to continue, and otherwise prepares nothing", async () => {
  const good = await reviewing(3, 3, { ...FEW, metrics: { crashes: { margin: 0.25 } } });
  expect((await good.review()).review).toMatchObject({ action: "continue", step: "raise", percentage: 50, revision: 1 });
  // An incident written down while it waited for the approval changes the recommendation.
  await good.call(`${good.base}/external-incidents`, {
    method: "POST",
    body: { title: "Outage", startedAt: good.start - 2 * DAY },
  });
  expect((await good.recheck()).code).not.toBe(0);
  const unknown = await reviewing(0);
  expect((await unknown.review()).review).toMatchObject({ action: "observe", step: "none" });
  expect((await unknown.run("00000000-0000-4000-8000-000000000000")).err).toContain("Pulso is not evaluating update");
});

it("keeps every job that changes something behind the approval of production", async () => {
  type Job = { environment?: string; if?: string; steps: { run?: string; env?: Record<string, string> }[] };
  type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job> };
  const read = async (name: string) =>
    Bun.YAML.parse(await Bun.file(`${EXAMPLE}.github/workflows/${name}.yml`).text()) as Workflow;
  const next = await read("ota-next-step");
  expect(Object.keys(next.on)).toEqual(["workflow_dispatch"]);
  const secretsOf = (job: Job) => JSON.stringify(job.steps.map((step) => step.env ?? {}));
  expect(secretsOf(next.jobs.review!)).not.toMatch(/OTA_PRIVATE_KEY|secrets\.PULSO_API_TOKEN/);
  for (const name of ["raise", "rollback"]) expect(next.jobs[name]).toMatchObject({ environment: "production" });
  const promote = await read("ota-promote");
  expect(promote.jobs.production).toMatchObject({ environment: "production" });
  for (const job of [next.jobs.review!, promote.jobs.preview!]) expect(job.steps[0]?.run).toContain("required_reviewers");
});
