import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import {
  call,
  COMMIT,
  db,
  failure,
  issueId,
  OTHER_COMMIT,
  reset,
  send,
  server,
  shop,
  token,
} from "./helpers/issue-diagnostic.ts";
import { tempDir } from "./helpers/native.ts";
import { shortId } from "../src/util.ts";

// `pulso fix` as a CI job runs it, against a server on a local port that keeps every request.
const CLI = new URL("../../../packages/cli/index.js", import.meta.url).pathname;
const PR = "https://example.invalid/shop/checkout/pull/412";
const REPOSITORY = "https://example.invalid/shop/checkout";
const SECRET = "hunter2";
const hash = (c: string) => c.repeat(64);

let http: ReturnType<typeof Bun.serve>;
let dir: string;
let requests: { method: string; url: string; body: string; headers: string }[];
/** Runs before the server answers, to change something meanwhile. */
let meanwhile: ((method: string) => Promise<unknown>) | null;

beforeAll(async () => {
  dir = await tempDir("fix");
  http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const [url, body] = [req.url.slice(new URL(req.url).origin.length), await req.text()];
      requests.push({ method: req.method, url, body, headers: JSON.stringify([...req.headers]) });
      await meanwhile?.(req.method);
      return server.request(url, { method: req.method, headers: req.headers, ...(body ? { body } : {}) });
    },
  });
});
afterAll(async () => {
  await http.stop(true);
  await Bun.$`rm -rf ${dir}`.quiet();
});
beforeEach(async () => {
  await reset();
  [requests, meanwhile] = [[], null];
  await send([failure()]);
});

const pulso = async (args: string[], secret?: string) => {
  const env: Record<string, string | undefined> = { ...process.env, PULSO_API_TOKEN: secret, PULSO_ADMIN_TOKEN: undefined };
  const proc = Bun.spawn(["bun", CLI, "fix", ...args], { cwd: dir, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
};
const target = () => ["--endpoint", `http://127.0.0.1:${http.port}`, "--app", shop.id, "--issue", issueId()];
const writer = () => token(["write"], [shop.id]);
const report = async (args: string[], id = "pr-412") => pulso(["report", ...target(), "--id", id, ...args], await writer());
const fixes = async () => (await call(`/api/apps/${shop.id}/issues/${issueId()}/fixes`)).body.fixes;

const file = async (content: unknown) => {
  const path = `${dir}/${shortId()}.json`;
  const text = JSON.stringify(content, null, 2);
  await Bun.write(path, text);
  return { path, sha256: new Bun.CryptoHasher("sha256").update(text).digest("hex") };
};
/** Records with everything that must not leave the machine. */
const reproduction = (change: (r: any) => void = () => {}) => {
  const record = {
    ...{ format: "pulso.issue-reproduction", version: 1, app: shop.id, deleteAfter: 1 },
    issue: { id: issueId(), occurrenceId: "occurrence-1", diagnosticSha256: hash("a"), error: { type: SECRET, message: SECRET } },
    source: { repository: REPOSITORY, commitSha: COMMIT, treeSha: OTHER_COMMIT, project: SECRET, changes: [] },
    scenario: { platform: "ios", device: SECRET, steps: [{ text: SECRET }], expected: SECRET, actual: SECRET },
    evidence: { log: { excerpt: SECRET }, screen: { excerpt: SECRET }, screenshot: null },
    checks: ["source", "platform", "error", "frame"].map((check) => ({ check, status: "pass" })),
    result: { outcome: "reproduced", confirmed: true },
  };
  change(record);
  return file(record);
};
const regression = (reproductionSha256: string, change: (r: any) => void = () => {}) => {
  const record = {
    ...{ format: "pulso.issue-regression", version: 1, app: shop.id, repository: REPOSITORY, project: SECRET, platform: "ios" },
    issue: { id: issueId(), occurrenceId: "occurrence-1", diagnosticSha256: hash("a"), reproductionSha256 },
    test: { file: `/Users/${SECRET}/test.ts`, sha256: hash("c"), configDigest: hash("d") },
    before: { commitSha: COMMIT, changes: [], run: { id: SECRET }, failure: { observed: SECRET } },
    after: { commitSha: OTHER_COMMIT, changes: [], run: { id: SECRET }, assertions: 1 },
    checks: [{ check: "before", status: "pass" }],
    result: { proven: true },
  };
  change(record);
  return file(record);
};

describe("pulso fix report", () => {
  it("sends only the named values of the records, and shows them", async () => {
    const first = await reproduction();
    const second = await regression(first.sha256);
    const args = ["--reproduction", first.path, "--regression", second.path, "--pr", PR, "--commit", OTHER_COMMIT];
    const all = [...args, "--ci", "passed", "--ci-url", `${REPOSITORY}/actions/runs/9`];
    const expected = {
      affectedCommit: COMMIT,
      repository: REPOSITORY,
      reproduction: {
        ...{ outcome: "reproduced", confirmed: true, commitSha: COMMIT, platform: "ios" },
        ...{ diagnosticSha256: hash("a"), recordSha256: first.sha256 },
      },
      regression: {
        ...{ proven: true, affectedCommit: COMMIT, fixedCommit: OTHER_COMMIT, platform: "ios" },
        ...{ testSha256: hash("c"), recordSha256: second.sha256 },
      },
      pullRequestUrl: PR,
      fixCommit: OTHER_COMMIT,
      ci: { status: "passed", commitSha: OTHER_COMMIT, url: `${REPOSITORY}/actions/runs/9` },
    };
    // Without a server or a token.
    const dry = await pulso(["report", "--app", shop.id, "--issue", issueId(), "--id", "pr-412", "--dry-run", "--json", ...all]);
    expect({ ...dry, out: JSON.parse(dry.out) }).toEqual({ code: 0, err: "", out: expected });
    expect(requests).toEqual([]);

    const { code, out, err } = await report(all);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(requests.map(({ method, url }) => [method, url])).toEqual([
      ["PATCH", `/api/apps/${shop.id}/issues/${issueId()}/fixes/pr-412`],
    ]);
    expect(JSON.parse(requests[0]!.body)).toEqual(expected);
    expect(out).toContain(requests[0]!.body);
    expect(out).toContain("not verified");
    for (const text of [JSON.stringify(requests), out]) {
      for (const hidden of [SECRET, "occurrence-1", dir]) expect(text).not.toContain(hidden);
    }
    expect((await fixes())[0]).toMatchObject({ checked: { regression: "same_commit", ci: "same_commit" } });
  });

  it("adds from several jobs, is safe to repeat, and replaces only when asked", async () => {
    await report(["--ci", "failed", "--ci-commit", OTHER_COMMIT, "--deployment", "prod-1"]);
    expect((await report(["--deployment", "prod-1"])).code).toBe(0);
    const again = ["--ci", "passed", "--ci-commit", OTHER_COMMIT];
    const refused = await report(again);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("--replace");
    expect((await fixes())[0].revision).toBe(1);

    // A flag names one deployment, and the others stay.
    expect((await report([...again, "--deployment", "prod-2", "--replace"])).code).toBe(0);
    expect((await fixes())[0].reported).toMatchObject({
      ci: { value: { status: "passed" } },
      declaredDeployments: { value: ["prod-1", "prod-2"] },
    });
    expect((await report(["--pr", PR, "--replace"], "new")).code).toBe(0);
  });

  it("does not overwrite what somebody else changes between its two requests", async () => {
    await report(["--pr", PR]);
    const path = `/api/apps/${shop.id}/issues/${issueId()}/fixes/pr-412`;
    meanwhile = async (method) => {
      if (method === "PATCH") await call(path, { method: "PATCH", body: { pullRequestUrl: `${PR}0`, revision: 1 } });
    };
    const late = await report(["--pr", `${PR}1`, "--replace"]);
    expect(late.code).toBe(2);
    expect(late.err).toContain("Somebody changed it meanwhile");
    expect((await fixes())[0].reported.pullRequestUrl.value).toBe(`${PR}0`);
  });

  it("refuses records that do not fit, before sending anything", async () => {
    const good = await reproduction();
    const cases: [string[], string, number][] = [
      [["--reproduction", (await reproduction((r) => (r.app = "other"))).path], "another app or issue", 2],
      [["--reproduction", (await reproduction((r) => (r.issue.id = "other"))).path], "another app or issue", 2],
      [["--reproduction", (await reproduction((r) => (r.checks[0].status = "fail"))).path], "damaged", 2],
      [["--reproduction", (await reproduction((r) => (r.scenario.platform = SECRET))).path], "damaged", 2],
      [["--reproduction", (await reproduction((r) => (r.source.repository = `https://a:${SECRET}@b.c/`))).path], "https URL", 2],
      [["--regression", good.path], "not a record of pulso regression", 2],
      [["--reproduction", good.path, "--regression", (await regression(hash("0"))).path], "another reproduction", 2],
      [["--regression", (await regression(hash("0"), (r) => (r.checks = []))).path], "damaged", 2],
      [["--reproduction", good.path, "--affected-commit", OTHER_COMMIT], "--affected-commit", 2],
      [["--pr", "http://example.invalid/1"], "--pr takes", 1],
      [["--pr", `${PR}?token=${SECRET}`], "--pr takes", 1],
      [["--commit", "8f464cc"], "full commit SHA", 1],
      [["--commit", ""], "--commit is empty", 1],
      [["--ci", "passed"], "--ci-commit", 1],
      [["--ci", "success", "--commit", COMMIT], "passed or failed", 1],
      [["--ci-url", PR, "--pr", PR], "Pass --ci", 1],
      [[], "nothing to report", 1],
      [["--log", good.path], "does not take --log", 1],
    ];
    const results = await Promise.all(cases.map(([args]) => report(args)));
    for (const [i, [args, message, code]] of cases.entries()) {
      expect([args, results[i]!.code]).toEqual([args, code]);
      expect(results[i]!.err).toContain(message);
      expect(results[i]!.err).not.toContain(SECRET);
    }
    expect(requests).toEqual([]);
  });

  it("needs the write scope, and lists with it", async () => {
    const args = [...target(), "--id", "pr-412", "--pr", PR];
    const reader = await token(["read"], [shop.id]);
    expect((await pulso(["report", ...args], reader)).err).toContain("lacks the write scope");
    expect((await pulso(["report", ...args])).err).toContain("PULSO_API_TOKEN");
    const secret = await writer();
    expect((await pulso(["report", ...args], secret)).out).not.toContain(secret);
    const listed = await pulso(["list", ...target(), "--lang", "es"], secret);
    expect(JSON.parse(listed.out).fixes[0].fixId).toBe("pr-412");
    expect((await pulso(["report", ...args, "--lang", "es", "--release", "r1"], secret)).out).toContain("sin verificar");
    const status = db.prepare("SELECT status FROM issues").get();
    expect(status).toEqual({ status: "open" });
  });
});
