import { expect, test } from "bun:test";
import { afterMerge, select, testedBy } from "./changes.mjs";
test.each([
  ["README.es.md", []],
  ["Dockerfile", ["container"]],
  ["sdks/flutter/pubspec.yaml", ["dependencies", "flutter"]],
  ["packages/sdk/src/index.ts", ["sdk", "quality"]],
  ["packages/mcp/src/server.ts", ["mcp", "sdk", "quality"]],
  ["packages/cli/index.js", ["sdk", "server", "quality", "container"]],
  [".github/ci/release.mjs", ["sdk", "quality"]],
  ["docs/brand/github-social-preview.png", []],
  ["docs/sdk.es.md", ["website", "quality"]],
  ["docs/alerts.md", ["website", "quality"]],
  ["docs/mcp-tools.es.md", ["website", "quality"]],
  ["docs/privacy.es.md", ["website", "quality"]],
  ["docs/security-center.md", ["website", "quality"]],
  ["apps/dashboard/test/overview.test.tsx", ["dashboard", "quality"]],
  ["apps/server/test/queries.test.ts", ["server", "quality"]],
  ["apps/dashboard/src/App.tsx", ["dashboard", "quality", "container"]],
  ["apps/website/src/Home.astro", ["website", "quality"]],
  ["apps/website/src/tokens.css", ["dashboard", "website", "quality", "container"]],
  ["apps/server/src/metrics.ts", ["dashboard", "server", "protocol", "mcp", "quality", "container"]],
  ["apps/server/src/routes/members.ts", ["dashboard", "server", "protocol", "mcp", "quality", "container"]],
  ["sdks/kotlin/gradlew", ["kotlin", "kmp"]],
  ["sdks/kotlin-compose/src/main/kotlin/dev/pulso/compose/PulsoSurveyUi.kt", ["kotlin"]],
  ["examples/generated/SharedEvents.kt", ["kmp"]],
  ["examples/generated/Events.swift", ["swift"]],
  ["Package.swift", ["dependencies", "swift"]],
  ["examples/flutter/lib/main.dart", ["flutter"]],
  ["examples/react-web/src/main.tsx", ["sdk", "quality"]],
])("%s selects only related jobs", (path, expected) => expect([...select([path])]).toEqual(expected));
test("test files never suppress builds selected by source files", () => {
  const source = "apps/server/src/metrics.ts";
  expect(select([source, "apps/server/test/queries.test.ts"])).toEqual(select([source]));
});
test("changes across components accumulate", () =>
  expect(select(["sdks/swift/A.swift", "sdks/flutter/a.dart"])).toEqual(new Set(["swift", "flutter"])));
test.each(["protocol/events.json", "apps/server/src/protocol.ts", "bun.lock", ".github/workflows/platforms.yml", "unknown"])(
  "%s runs the full suite",
  (path) => expect(select([path])).toEqual(select([], true)),
);

// GitHub's answers for a squash merge of #7. `change` edits them before they are read.
const github = (change = () => {}) => {
  const answers = {
    "commits/main1/pulls": [{ number: 7, merged_at: "2026-12-24T00:00:00Z", merge_commit_sha: "main1", head: { sha: "head1" } }],
    "git/commits/main1": { tree: { sha: "tree1" } },
    "git/commits/head1": { tree: { sha: "tree1" } },
    "commits/head1/check-runs?check_name=verify&filter=latest": {
      check_runs: [{ app: { slug: "github-actions" }, conclusion: "success" }],
    },
  };
  change(answers);
  return async (path) => answers[path] ?? Promise.reject(new Error(`unexpected ${path}`));
};
const verify = "commits/head1/check-runs?check_name=verify&filter=latest";
test("a merge with the files its pull request tested is not checked again", async () =>
  expect(await testedBy("main1", github())).toBe(7));
test.each([
  ["no pull request", (a) => (a["commits/main1/pulls"] = [])],
  ["a pull request that only contains the commit", (a) => (a["commits/main1/pulls"][0].merge_commit_sha = "other")],
  ["other files, because main moved", (a) => (a["git/commits/main1"].tree.sha = "tree2")],
  ["failed checks", (a) => (a[verify].check_runs[0].conclusion = "failure")],
  ["unfinished checks", (a) => (a[verify].check_runs[0].conclusion = null)],
  ["no checks", (a) => (a[verify].check_runs = [])],
  ["a check of another app", (a) => (a[verify].check_runs[0].app.slug = "other")],
])("a merge with %s is checked", async (_, change) => expect(await testedBy("main1", github(change))).toBe(null));
test("a tested merge only refreshes the caches when dependencies changed", () => {
  expect(afterMerge(select(["sdks/kotlin/build.gradle.kts", "apps/server/src/metrics.ts"]))).toEqual(new Set(["kotlin"]));
  expect(afterMerge(select(["sdks/kotlin/src/main/kotlin/A.kt", "bunfig.toml"]))).toEqual(new Set(["kotlin", "flutter", "kmp"]));
  expect(afterMerge(select(["sdks/kotlin/src/main/kotlin/A.kt"]))).toEqual(new Set());
});
