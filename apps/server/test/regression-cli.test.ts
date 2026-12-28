import { afterAll, beforeAll, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the CLI reads and writes real files.
import { existsSync, readdirSync, statSync } from "node:fs";
import { git, makeRepository, REPOSITORY, type Repository, startCheckout } from "./helpers/checkout-cli.ts";
import { e2eReport, type RunOptions } from "./helpers/e2e-report.ts";
import { shop } from "./helpers/issue-diagnostic.ts";
import { nowMillis, shortId } from "../src/util.ts";

const FILES = { "package.json": JSON.stringify({ dependencies: { expo: "~58.1.5" } }), "package-lock.json": "{}" };
const APP = "com.example.shop";
const MESSAGE = "Cannot read total";
const press = (label: string) => ({ action: "press", args: [`role="button" label="${label}" || label="${label}"`] });
const STEPS = [
  { action: "open", args: [APP, "--relaunch", "--platform", "ios"] },
  press("Remove discount"),
  { action: "wait", args: ['label="No discount"', "5000"] },
  press("Pay"),
  { action: "wait", args: [`label="${MESSAGE}"`, "8000"] },
];

let cli: Awaited<ReturnType<typeof startCheckout>>;
let repo: Repository;
let fixed: string;
let checkout: { directory: string; source: string };
let evidence: any;

beforeAll(async () => {
  [cli, repo] = [await startCheckout(), await makeRepository(FILES)];
  await cli.register("releases", { releaseId: "shop-1", commitSha: repo.released, repository: REPOSITORY });
  const { out } = await cli.prepare(repo, ["--issue", await cli.fail({ releaseId: "shop-1" })]);
  checkout = JSON.parse(out);
  evidence = await Bun.file(`${checkout.directory}/pulso-checkout.json`).json();
  fixed = `${repo.base}/fixed`;
  await git(repo.base, "clone", "--quiet", repo.dir, fixed);
  await git(fixed, "remote", "set-url", "origin", `${REPOSITORY}.git`);
});
afterAll(() => cli.stop());

const reproduction = (change: (record: any) => void = () => {}) => {
  const copy = {
    format: "pulso.issue-reproduction",
    version: 1,
    deleteAfter: nowMillis() + 1_000_000,
    app: shop.id,
    issue: {
      id: evidence.issueId,
      occurrenceId: evidence.occurrenceId,
      diagnosticSha256: "a".repeat(64),
      error: { type: "TypeError", message: MESSAGE, frame: null },
    },
    source: { repository: REPOSITORY, commitSha: evidence.commitSha, treeSha: evidence.treeSha, project: "." },
    scenario: {
      platform: "ios",
      device: "iPhone 18 Pro",
      steps: STEPS as any[],
      expected: "It shows the total",
      actual: "It fails",
    },
    tool: { name: "agent-device", version: "0.22.0" },
    checks: ["source", "platform", "error", "frame"].map((check) => ({ check, status: "pass" })),
    result: { outcome: "reproduced", confirmed: true },
  };
  change(copy);
  return write(JSON.stringify(copy));
};
const write = async (content: string) => {
  const path = `${repo.base}/${shortId()}.json`;
  await Bun.write(path, content);
  return path;
};
type Values = Record<string, string | undefined>;
const flags = (values: Values) => Object.entries(values).flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, v]));

const create = async (values: Values = {}, change?: (record: any) => void) => {
  const out = `${repo.base}/kit-${shortId()}`;
  const all = { file: await reproduction(change), out, "expect-text": "Paid 40", ...values };
  const result = await cli.pulso(["regression", "create", ...flags(all), "--json"], repo);
  const test = Bun.file(`${out}/tests/regression.e2e.ts`);
  return { ...result, kit: out, test: (await test.exists()) ? await test.text() : "" };
};
/** The hash as the generated configuration computes it, which is what a report has. */
const hashOf = async (kit: string) => {
  const config = (await Bun.file(`${kit}/e2e.config.ts`).text()).replace(/^import (?:type )?\{ (?:mobile|E2EConfig) \}.*$/gm, "");
  const path = `${kit}/copy.config.ts`;
  await Bun.write(path, `const mobile = (options: unknown) => options;\ntype E2EConfig = unknown;\n${config}`);
  // Next to the real files, whose names it reads.
  const { default: found } = await import(path);
  return found.projectId as string;
};
const record = async (kit: string, runs: { before?: RunOptions; after?: RunOptions } = {}, values: Values = {}) => {
  const project = await hashOf(kit);
  const text = await Bun.file(`${kit}/tests/regression.e2e.ts`).text();
  const line = text.split("\n").findIndex((l) => l.includes("expect(")) + 1;
  for (const side of ["before", "after"] as const)
    await e2eReport(`${kit}/${side}`, { project, line, isFailed: side === "before", message: MESSAGE, ...runs[side] });
  const out = `${repo.base}/${shortId()}.json`;
  const all: Values = {
    ...{ dir: checkout.directory, file: await reproduction(), kit, fixed, commit: repo.latest, out },
    ...{ before: `${kit}/before/report.json`, after: `${kit}/after/report.json`, ...values },
  };
  const result = await cli.pulso(["regression", "record", ...flags(all)], repo);
  const saved = Bun.file(out);
  return { ...result, out: result.out, path: out, saved: (await saved.exists()) ? await saved.json() : null };
};
const failed = (saved: any) => Object.fromEntries(saved.checks.filter((c: any) => c.reason).map((c: any) => [c.check, c.reason]));

describe("pulso regression create", () => {
  it("writes the recorded steps with locators, and what should happen instead of the error", async () => {
    const { code, err, out, kit, test } = await create();
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(JSON.parse(out)).toMatchObject({
      platform: "ios",
      pending: [],
      leftOut: [5],
      commands: {
        before: expect.stringContaining("E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 npx e2e run '--device=iPhone 18 Pro'"),
      },
    });
    const body = test.split("\n").map((line) => line.trim());
    expect(body.slice(body.indexOf("await app.open();"), -2)).toEqual([
      "await app.open();",
      String.raw`await device.locator("role=\"button\" label=\"Remove discount\" || label=\"Remove discount\"").tap();`,
      String.raw`await device.locator("label=\"No discount\"").first().waitFor({ state: "visible", timeout: 5000 });`,
      String.raw`await device.locator("role=\"button\" label=\"Pay\" || label=\"Pay\"").tap();`,
      "// Step 5 waited for the error of the issue, which is not what should happen.",
      '// What should happen: "It shows the total"',
      'await expect(screen.getByText("Paid 40")).toBeVisible();',
    ]);
    const config = await Bun.file(`${kit}/e2e.config.ts`).text();
    for (const part of ["retries: 0", 'cache: "off"', `bundleId: "${APP}"`]) expect(config).toContain(part);
    expect(existsSync(`${kit}/node_modules`)).toBe(false);
    expect(readdirSync(repo.trap)).toEqual([]);
  });

  it("leaves what it cannot translate as an error, never out", async () => {
    const steps = [
      { action: "open", args: [APP, "--relaunch"] },
      { text: "Open the cart" },
      { action: "press", args: ["@e3"] },
      { action: "press", args: ["120", "300"] },
      { action: "press", args: ['label="Pay"', "--hold-ms", "900"] },
      { action: "fill", args: ['id="password"', "[redacted]"] },
      { action: "fill", args: ['id="login"', "${LOGIN}"] },
      { action: "scroll", args: ["down"] },
      { action: "fill", args: ['id="coupon"', "TEN"] },
      { action: "wait", args: [`label="${MESSAGE}"`] },
      { action: "press", args: ['label="Dismiss"'] },
    ];
    const { out, kit, test } = await create({ "expect-text": undefined }, (r) => (r.scenario.steps = steps));
    expect(JSON.parse(out).pending.map(({ step }: any) => step)).toEqual([2, 3, 4, 5, 6, 7, 8, 11, null]);
    expect(test.match(/throw new Error\("PULSO_UNFINISHED: /g)).toHaveLength(9);
    expect(test).toContain(String.raw`await device.locator("id=\"coupon\"").fill("TEN");`);
    const { code, err, saved } = await record(kit);
    expect({ code, saved }).toEqual({ code: 2, saved: null });
    expect(err).toContain("not finished");
  });

  it("keeps the text of the record as text", async () => {
    const evil = '"); process.exit(9); //\n*/ ${process.exit(9)} `\u2028process.exit(9)\u202e';
    const { code, kit, test } = await create({}, (r) => {
      r.scenario.expected = evil;
      r.issue.id = 'x"); process.exit(9)//';
      r.scenario.steps = [
        STEPS[0],
        { text: evil },
        { action: "press", args: [`label="${evil}"`] },
        { action: "fill", args: ["id=a", `a${evil}`] },
      ];
      r.scenario.device = "$(touch pwned)";
    });
    expect(code).toBe(0);
    expect(test).not.toMatch(/[\u2028\u202e]/);
    // Its only calls are the ones that the generator writes.
    const calls: string[] = [];
    const scope = {
      test: (title: string) => calls.push(title),
      process: { exit: () => calls.push("ran") },
    };
    const js = new Bun.Transpiler({ loader: "ts" }).transformSync(test).replace(/^import .*$/gm, "");
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- what is under test is that the text is not code.
    new Function(...Object.keys(scope), js)(...Object.values(scope));
    expect(calls).toEqual(['issue x"); process.exit(9)// does not happen again']);
    expect(js.match(/process\.exit/g)?.length).toBeGreaterThan(0);
    expect(await Bun.file(`${kit}/e2e.config.ts`).text()).not.toContain("process.exit");
  });

  it("refuses what is not a confirmed reproduction, and never overwrites", async () => {
    const cases: [Values, ((r: any) => void) | undefined, string, number][] = [
      [{}, (r) => (r.result.confirmed = false), "not confirmed", 2],
      [{}, (r) => (r.result.outcome = "not-reproduced"), "not confirmed", 2],
      [{}, (r) => (r.checks[3].status = "unknown"), "damaged", 2],
      [{}, (r) => (r.source.commitSha = "main"), "damaged", 2],
      [{}, (r) => (r.scenario.steps = [{ action: "a;b", args: [] }]), "damaged", 2],
      [{}, (r) => (r.format = "pulso.issue-diagnostic"), "not a record", 2],
      [{}, (r) => (r.scenario.steps = [{ text: "Pay" }]), "Pass --bundle-id", 2],
      [{ "expect-text": MESSAGE }, undefined, "is the error", 2],
      [{ out: checkout.source }, undefined, "already exists", 2],
      [{ "bundle-id": 'a.b"; x' }, undefined, "Expected --bundle-id", 1],
      [{ platform: "ios" }, undefined, "does not take --platform", 1],
      [{ out: undefined }, undefined, "pulso regression create --file", 1],
    ];
    for (const [values, change, message, code] of cases) {
      const result = await create(values, change);
      expect(result.err).toContain(message);
      expect(result.code).toBe(code);
    }
  });
});

describe("pulso regression record", () => {
  it("proves that the same test failed before the fix and passes after it", async () => {
    const { kit } = await create();
    const { code, err, out, saved, path } = await record(kit);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("Proven");
    expect(out).toContain("does not say that the issue is fixed in production");
    expect(saved).toMatchObject({
      format: "pulso.issue-regression",
      version: 1,
      app: shop.id,
      issue: { id: evidence.issueId, reproductionSha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      platform: "ios",
      test: { file: "tests/regression.e2e.ts", configDigest: "b".repeat(64) },
      tool: { name: "e2e", version: "0.26.1", engine: "mobile", engineVersion: "0.13.1" },
      before: {
        commitSha: repo.released,
        changes: [],
        run: { id: expect.stringMatching(/^[0-9a-f-]{36}$/) },
        failure: { sameError: true },
      },
      after: { commitSha: repo.latest, changes: [], assertions: 1 },
      declared: [expect.any(String), expect.any(String)],
      result: { proven: true },
    });
    expect(`pulso-regression-${saved.test.sha256}`).toBe(await hashOf(kit));
    expect(await Bun.file(path).text()).not.toContain(repo.base);
    expect(statSync(path).mode & 0o077).toBe(0);
    // `pulso fix` understands this record.
    const send = { app: shop.id, issue: evidence.issueId, id: "pr-1", regression: path };
    const sent = await cli.pulso(["fix", "report", ...flags(send), "--dry-run", "--json"], repo);
    expect(JSON.parse(sent.out).regression).toMatchObject({
      proven: true,
      fixedCommit: repo.latest,
      testSha256: saved.test.sha256,
    });
  });

  it.each<[string, { before?: RunOptions; after?: RunOptions }, Record<string, string>]>([
    ["a test that passes without the fix", { before: { isFailed: false } }, { before: "passed" }],
    ["a test that still fails", { after: { isFailed: true } }, { after: "failed" }],
    ["an app that never loaded", { before: { isAlive: false, screen: "No script URL provided" } }, { before: "other-failure" }],
    ["another failure", { before: { code: "LOCATOR_NOT_FOUND", screen: "Shop" } }, { before: "other-failure" }],
    ["a failure outside of the test", { before: { phase: "beforeEach" } }, { before: "setup" }],
    ["an infrastructure failure", { before: { category: "infrastructure" } }, { before: "setup" }],
    ["a timeout", { before: { status: "timed-out" } }, { before: "not-a-failure" }],
    ["a test of the old error", { before: { locator: `getByText("${MESSAGE}")` } }, { before: "old-error" }],
    ["a skipped test", { after: { status: "skipped" } }, { after: "skipped" }],
    ["a flaky test", { after: { status: "flaky", attempts: 2 } }, { after: "retried" }],
    ["retries", { before: { attempts: 2 } }, { before: "retried" }],
    ["test.fail", { before: { isExpected: true } }, { before: "expected-failure" }],
    ["a model", { after: { isAgent: true } }, { after: "model" }],
    ["several tests", { after: { isPartial: true } }, { after: "partial" }],
    ["an error of the run", { before: { hasError: true } }, { before: "run-error" }],
    ["no assertion", { after: { line: undefined } }, { after: "no-assertion" }],
    ["another assertion", { after: { line: 2 } }, { after: "no-assertion" }],
    ["another test", { before: { project: "pulso-regression-" + "0".repeat(64) } }, { test: "other-test" }],
    ["another configuration", { after: { digest: "c".repeat(64) } }, { test: "other-test" }],
    ["another version of E2E", { after: { version: "0.27.0" } }, { test: "other-tool" }],
    ["another platform", { after: { platform: "android" } }, { platform: "other-platform" }],
  ])("does not accept %s", async (_, runs, expected) => {
    const { kit } = await create();
    const { code, saved, out } = await record(kit, runs);
    expect(code).toBe(3);
    expect(out).toContain("Not proven");
    expect(saved.result).toEqual({ proven: false });
    expect(failed(saved)).toEqual(expected);
  });

  it("accepts a step that the error of the issue interrupted, if the test then checks something", async () => {
    const { kit } = await create();
    const before = { code: "LOCATOR_NOT_FOUND" };
    expect((await record(kit, { before })).saved.result).toEqual({ proven: true });
    expect(failed((await record(kit, { before, after: { line: undefined } })).saved)).toEqual({ after: "no-assertion" });
    // The screen that the report names is not the one that is there.
    const { saved } = await record(kit, { before: { ...before, isTampered: true } });
    expect(saved.before.failure.sameError).toBeNull();
    expect(failed(saved)).toEqual({ before: "other-failure" });
  });

  it("checks both versions of the code, and that the runs are two", async () => {
    const { kit } = await create();
    await git(fixed, "checkout", "--quiet", repo.released);
    expect(failed((await record(kit)).saved)).toEqual({ "fixed-source": "other-commit" });
    await git(fixed, "checkout", "--quiet", repo.latest);
    await Bun.write(`${fixed}/src/new.ts`, "");
    await Bun.write(`${checkout.source}/src/new.ts`, "");
    const { saved } = await record(kit);
    expect(failed(saved)).toEqual({ "affected-source": "changed", "fixed-source": "changed" });
    expect(saved.after.changes).toEqual(["src/new.ts"]);
    await Bun.$`rm ${fixed}/src/new.ts ${checkout.source}/src/new.ts`.quiet();
    const same = await record(kit, {}, { after: `${kit}/before/report.json` });
    expect(failed(same.saved)).toEqual({ test: "same-run", after: "failed" });
  });

  it("refuses what does not belong together", async () => {
    const { kit } = await create();
    const worktree = `${repo.base}/worktree`;
    await git(fixed, "worktree", "add", "--quiet", "--detach", worktree, repo.latest);
    const cases: [Values, string, number][] = [
      [{ commit: repo.released }, "is the affected one", 2],
      [{ commit: "0".repeat(40) }, "does not have commit", 2],
      [{ commit: repo.latest.slice(0, 12) }, "takes the full SHA", 1],
      [{ fixed: worktree }, "not a worktree", 2],
      [{ dir: repo.dir }, "not a checkout", 2],
      [{ file: await reproduction((r) => (r.issue.id = "other")) }, "issueId is different", 2],
      [{ kit: repo.dir }, "has no e2e.config.ts", 2],
      [{ before: await write("{}") }, "not a report.json", 2],
      [{ out: `${fixed}/regression.json` }, "cannot be inside the code", 2],
    ];
    for (const [values, message, code] of cases) {
      const result = await record(kit, {}, values);
      expect(result.err).toContain(message);
      expect(result).toMatchObject({ code, saved: null });
    }
    const path = `${kit}/tests/regression.e2e.ts`;
    await Bun.write(path, `import { x } from "../other.ts";\n${await Bun.file(path).text()}`);
    expect((await record(kit)).err).toContain("imports something else: ../other.ts");
  });
});
