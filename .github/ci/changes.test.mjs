import { expect, test } from "bun:test";
import { select } from "./changes.mjs";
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
  ["docs/privacy.es.md", ["website", "quality"]],
  ["apps/dashboard/src/App.tsx", ["dashboard", "quality", "container"]],
  ["apps/website/src/Home.astro", ["website", "quality"]],
  ["apps/website/src/tokens.css", ["dashboard", "website", "quality", "container"]],
  ["apps/server/src/metrics.ts", ["dashboard", "server", "protocol", "quality", "container"]],
  ["sdks/kotlin/gradlew", ["kotlin", "kmp"]],
  ["sdks/kotlin-compose/src/main/kotlin/dev/pulso/compose/PulsoSurveyUi.kt", ["kotlin"]],
  ["examples/generated/SharedEvents.kt", ["kmp"]],
  ["examples/generated/Events.swift", ["swift"]],
  ["Package.swift", ["dependencies", "swift"]],
  ["examples/flutter/lib/main.dart", ["flutter"]],
  ["examples/react-web/src/main.tsx", ["sdk", "quality"]],
])("%s selects only related jobs", (path, expected) => expect([...select([path])]).toEqual(expected));
test("changes across components accumulate", () =>
  expect(select(["sdks/swift/A.swift", "sdks/flutter/a.dart"])).toEqual(new Set(["swift", "flutter"])));
test.each(["protocol/events.json", "apps/server/src/protocol.ts", "bun.lock", ".github/workflows/platforms.yml", "unknown"])(
  "%s runs the full suite",
  (path) => expect(select([path])).toEqual(select([], true)),
);
