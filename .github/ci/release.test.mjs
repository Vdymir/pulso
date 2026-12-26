import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditPackage, checkSwiftManifests, checkVersions, REPOSITORY } from "./release.mjs";

const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const tarball = (files, manifest = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "pulso-audit-"));
  dirs.push(dir);
  const all = {
    LICENSE: "MIT",
    "index.js": "export {};",
    "package.json": JSON.stringify({
      name: "@vdymirlabs/pulso-react",
      license: "MIT",
      repository: { type: "git", url: `git+${REPOSITORY}.git` },
      publishConfig: { access: "public", provenance: true },
      dependencies: { "@vdymirlabs/pulso": "^0.1.0" },
      ...manifest,
    }),
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return dir;
};

test("a clean package passes", () => expect(auditPackage(tarball({}), "@vdymirlabs/pulso-react")).toEqual([]));

test("placeholders in docs are not secrets", () =>
  expect(
    auditPackage(tarball({ "index.js": "// PULSO_API_TOKEN=pat_… publicKey: 'pk_demo'" }), "@vdymirlabs/pulso-react"),
  ).toEqual([]));

test("tests, local files, credentials and keys fail", () => {
  const problems = auditPackage(
    tarball({
      "test/client.test.js": "",
      "src/a.spec.ts": "",
      ".env.local": "",
      ".npmrc": "",
      "tsconfig.json": "{}",
      "keys/release.p12": "",
      "index.js": `const token = "pat_${"a".repeat(32)}"; // -----BEGIN RSA PRIVATE KEY-----`,
    }),
    "@vdymirlabs/pulso-react",
  );
  for (const expected of [
    "test/client.test.js must not ship (test or dependency folder)",
    "src/a.spec.ts must not ship (test file)",
    ".env.local must not ship (environment file)",
    ".npmrc must not ship (local configuration)",
    "tsconfig.json must not ship (local configuration)",
    "keys/release.p12 must not ship (key, certificate or database)",
    "index.js contains a Pulso secret token",
    "index.js contains a private key",
  ])
    expect(problems).toContain(`@vdymirlabs/pulso-react: ${expected}`);
});

test("install scripts, unexpected dependencies and workspace ranges fail", () =>
  expect(
    auditPackage(
      tarball(
        {},
        {
          scripts: { postinstall: "node steal.js", test: "bun test" },
          dependencies: { "@vdymirlabs/pulso": "workspace:^", "left-pad": "^1.0.0" },
        },
      ),
      "@vdymirlabs/pulso-react",
    ),
  ).toEqual([
    "@vdymirlabs/pulso-react: the postinstall script would run on users' machines",
    "@vdymirlabs/pulso-react: @vdymirlabs/pulso still uses workspace:^",
    "@vdymirlabs/pulso-react: unexpected dependency left-pad; add it to ALLOWED_DEPENDENCIES after review",
  ]));

test("missing provenance, repository and license fail", () =>
  expect(
    auditPackage(
      tarball({}, { publishConfig: { access: "public" }, repository: undefined, license: "ISC" }),
      "@vdymirlabs/pulso-react",
    ),
  ).toEqual([
    "@vdymirlabs/pulso-react: license must be MIT",
    `@vdymirlabs/pulso-react: repository.url must be git+${REPOSITORY}.git`,
    '@vdymirlabs/pulso-react: publishConfig must set access "public" and provenance true',
  ]));

test("the repository declares one version, and tags must match it", () => {
  expect(checkVersions()).toEqual([]);
  expect(checkVersions("v99.0.0")).toContain("packages/sdk/package.json: 0.10.0, expected 99.0.0 from v99.0.0");
  expect(checkVersions("release-1")).toContain("release-1: tags look like v1.2.3");
});

test("both Swift manifests support the same systems", () => {
  expect(checkSwiftManifests()).toEqual([]);
  const manifest = (system) =>
    `// swift-tools-version: 5.9\nplatforms: [${system}],\nproducts: [.library(name: "Pulso", targets: ["Pulso"])]`;
  expect(checkSwiftManifests(manifest(".iOS(.v15)"), manifest(".iOS(.v16)"))).toEqual([
    "Package.swift: platforms: [.iOS(.v15)], but sdks/swift has platforms: [.iOS(.v16)]",
  ]);
});

test("packed modules cannot import files outside the package", () => {
  const dir = tarball({
    "src/plan.ts": 'import { generate } from "../../../protocol/events.mjs"; export { generate };',
    "src/local.js": 'export * from "../index.js";',
  });
  expect(auditPackage(dir, "@vdymirlabs/pulso-react")).toEqual([
    "@vdymirlabs/pulso-react: src/plan.ts imports outside the package: ../../../protocol/events.mjs",
  ]);
});

test("packed executables require a Node shebang", () => {
  const problem = "@vdymirlabs/pulso-react: ./index.js must exist and start with #!/usr/bin/env node";
  const bin = (content) =>
    auditPackage(tarball({ "index.js": content }, { bin: { pulso: "./index.js" } }), "@vdymirlabs/pulso-react");
  expect(bin("export {};")).toEqual([problem]);
  expect(bin("#!/usr/bin/env bun\n// @bun\nexport {};")).toEqual([problem]);
  expect(bin("#!/usr/bin/env node\nexport {};")).toEqual([]);
});
