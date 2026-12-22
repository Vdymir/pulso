import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const native = ["swift", "kotlin", "flutter", "kmp"];
const all = [...native, "container", "dependencies", "dashboard", "website", "server", "sdk", "mcp", "protocol", "quality"];

// Unknown paths run everything. Classify generated documentation before generic Markdown.
export function select(paths, full = false) {
  const jobs = new Set(full ? all : []);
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
    // A dashboard test compares its design tokens with the ones of the website.
    if (path === "apps/website/src/tokens.css") jobs.add("dashboard");
    // Another one checks that the activity log has a sentence for every action the server records.
    if (/^apps\/server\/src\/[^/]+\.ts$/.test(path)) jobs.add("dashboard");
    if (/^(docs\/(sdk|integrations|integraciones|mcp|alerts|privacy)|skills\/README|SECURITY)(\.es)?\.md$/.test(path))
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
      jobs.add("server");
      jobs.add("protocol");
    } else if (/^(packages\/|examples\/(expo|react-web)\/|\.github\/ci\/release(\.test)?\.mjs$)/.test(path)) jobs.add("sdk");
    else return new Set(all);
  }
  if (["dashboard", "server", "website", "sdk", "mcp"].some((key) => jobs.has(key))) jobs.add("quality");
  if (jobs.has("dashboard") || jobs.has("server")) jobs.add("container");
  return jobs;
}

if (import.meta.main) {
  const { BASE, HEAD, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_OUTPUT } = process.env;
  const pr = GITHUB_EVENT_NAME === "pull_request";
  const full = GITHUB_EVENT_NAME === "workflow_dispatch" || GITHUB_REF.startsWith("refs/tags/") || !BASE || /^0+$/.test(BASE);
  const paths = full
    ? []
    : execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", BASE + (pr ? "..." : "..") + HEAD, "--"], {
        encoding: "utf8",
      })
        .split("\0")
        .filter(Boolean);
  const jobs = select(paths, full);
  console.log("Selected checks:", ["format", ...jobs].join(", "));
  for (const key of all) appendFileSync(GITHUB_OUTPUT, key + "=" + jobs.has(key) + "\n");
  appendFileSync(GITHUB_OUTPUT, "platforms=" + native.filter((key) => jobs.has(key)).join(" ") + "\n");
}
