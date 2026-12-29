import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const all = [
  "swift",
  "kotlin",
  "flutter",
  "kmp",
  "container",
  "dependencies",
  "dashboard",
  "website",
  "server",
  "sdk",
  "mcp",
  "protocol",
  "quality",
];

// Unknown paths run everything. Classify generated documentation before generic Markdown.
export function select(paths, full = false) {
  const jobs = new Set(full ? all : []);
  const testJobs = new Set();
  for (const path of paths) {
    if (/^(Dockerfile|\.dockerignore|docker-compose\.yml|compose\.secrets\.yml|\.github\/ci\/container\.sh)$/.test(path)) {
      jobs.add("container");
      continue;
    }
    if (
      /(^|\/)(package\.json|bun\.lock|pubspec\.(yaml|lock)|Package\.(swift|resolved)|[^/]+\.gradle(\.kts)?|libs\.versions\.toml)$/.test(
        path,
      )
    )
      jobs.add("dependencies");
    // Neither test directory enters the Docker build. Server fixtures do not change the API used by MCP or the SDKs.
    const tests = /^apps\/(dashboard|server)\/test\/.*\.tsx?$/.exec(path);
    if (tests) {
      testJobs.add(tests[1]);
      continue;
    }
    // A dashboard test compares its design tokens with the ones of the website.
    if (path === "apps/website/src/tokens.css") jobs.add("dashboard");
    // Another one checks that the activity log has a sentence for every action the server records.
    if (/^apps\/server\/src\/[^/]+\.ts$/.test(path)) jobs.add("dashboard");
    if (
      /^(docs\/(sdk|integrations|mcp|mcp-tools|mcp-service-tools|alerts|digests|privacy|stored-data|audit-log|security-center)|skills\/README|SECURITY)(\.es)?\.md$/.test(
        path,
      )
    )
      jobs.add("website");
    else if (path.startsWith("apps/website/")) jobs.add("website");
    else if (path.endsWith(".md") || /^(docs\/|LICENSE$|\.github\/ISSUE_TEMPLATE\/)/.test(path)) continue;
    else if (/^(Package\.swift$|sdks\/swift\/|examples\/(swiftui\/|generated\/Events\.swift$))/.test(path)) jobs.add("swift");
    else if (/^(sdks\/kotlin-multiplatform\/|examples\/generated\/SharedEvents\.kt$)/.test(path)) jobs.add("kmp");
    else if (/^(sdks\/kotlin(-compose)?\/|examples\/(android-compose\/|generated\/Events\.kt$))/.test(path)) {
      jobs.add("kotlin");
      if (/^sdks\/kotlin\/(gradlew|gradle\/wrapper\/)/.test(path)) jobs.add("kmp");
    } else if (/^(sdks\/flutter\/|examples\/(flutter\/|generated\/events\.dart$))/.test(path)) jobs.add("flutter");
    else if (path.startsWith("apps/dashboard/")) jobs.add("dashboard");
    else if (path.startsWith("packages/mcp/")) jobs.add("mcp").add("sdk");
    // The server tests drive the CLI's debug file uploads end to end.
    else if (path.startsWith("packages/cli/")) jobs.add("sdk").add("server");
    else if (path.startsWith("apps/server/") && path !== "apps/server/src/protocol.ts") {
      // The same dashboard test reads the actions that the routes record.
      if (path.startsWith("apps/server/src/routes/")) jobs.add("dashboard");
      jobs.add("server");
      jobs.add("protocol");
      // The MCP server's tests run every data tool against this API.
      jobs.add("mcp");
    } else if (/^(packages\/|examples\/(expo|react-web)\/|\.github\/ci\/release(\.test)?\.mjs$)/.test(path)) jobs.add("sdk");
    else return new Set(all);
  }
  const container = jobs.has("dashboard") || jobs.has("server");
  for (const job of testJobs) jobs.add(job);
  if (["dashboard", "server", "website", "sdk", "mcp"].some((key) => jobs.has(key))) jobs.add("quality");
  if (container) jobs.add("container");
  return jobs;
}

/**
 * The pull request whose checks already covered this commit of main, if any. A squash merge writes the pull request's
 * files again, so when both commits hold exactly the same tree and `verify` passed there, a new run repeats the same
 * checks. `get` reads a path of the repository's GitHub API.
 */
export async function testedBy(sha, get) {
  const pull = (await get(`commits/${sha}/pulls`)).find((pr) => pr.merged_at && pr.merge_commit_sha === sha);
  if (!pull) return null;
  const [merged, tested] = await Promise.all([sha, pull.head.sha].map((commit) => get(`git/commits/${commit}`)));
  if (merged.tree.sha !== tested.tree.sha) return null;
  const { check_runs: runs } = await get(`commits/${pull.head.sha}/check-runs?check_name=verify&filter=latest`);
  const passed = runs.length > 0 && runs.every((run) => run.app.slug === "github-actions" && run.conclusion === "success");
  return passed ? pull.number : null;
}

/** What main still runs after such a merge: only main may write the caches that these jobs share with pull requests. */
export const afterMerge = (jobs) =>
  new Set(["kotlin", "flutter", "kmp"].filter((key) => jobs.has("dependencies") && jobs.has(key)));

if (import.meta.main) {
  const { BASE, HEAD, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_OUTPUT, GITHUB_API_URL, GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  const pr = GITHUB_EVENT_NAME === "pull_request";
  const full = GITHUB_EVENT_NAME === "workflow_dispatch" || GITHUB_REF.startsWith("refs/tags/") || !BASE || /^0+$/.test(BASE);
  const paths = full
    ? []
    : execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", BASE + (pr ? "..." : "..") + HEAD, "--"], {
        encoding: "utf8",
      })
        .split("\0")
        .filter(Boolean);
  let jobs = select(paths, full);
  if (!full && GITHUB_EVENT_NAME === "push" && GITHUB_REF === "refs/heads/main") {
    const get = async (path) => {
      const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
        headers: { accept: "application/vnd.github+json", authorization: `Bearer ${GH_TOKEN}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
      return response.json();
    };
    // Without a clear answer, run everything the change selects.
    const pull = await testedBy(HEAD, get).catch((error) => console.log("Could not look for tested checks:", error.message));
    if (pull) {
      console.log(`Pull request #${pull} already passed these checks with the same files`);
      jobs = afterMerge(jobs);
    }
  }
  console.log("Selected checks:", ["format", ...jobs].join(", "));
  for (const key of all) appendFileSync(GITHUB_OUTPUT, key + "=" + jobs.has(key) + "\n");
}
