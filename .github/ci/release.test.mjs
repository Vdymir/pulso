import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditPackage, checkVersions, REPOSITORY } from "./release.mjs";

const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const tarball = (files, manifest = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "pulso-audit-"));
  dirs.push(dir);
  const all = {
    LICENSE: "MIT",
    "index.js": "export {};",
    "package.json": JSON.stringify({
      name: "@pulso/react",
      license: "MIT",
      repository: { type: "git", url: `git+${REPOSITORY}.git` },
      publishConfig: { access: "public", provenance: true },
      dependencies: { "@pulso/sdk": "^0.1.0" },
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

test("a clean package passes", () => expect(auditPackage(tarball({}), "@pulso/react")).toEqual([]));

test("placeholders in docs are not secrets", () =>
  expect(auditPackage(tarball({ "index.js": "// PULSO_API_TOKEN=pat_… publicKey: 'pk_demo'" }), "@pulso/react")).toEqual([]));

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
    "@pulso/react",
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
    expect(problems).toContain(`@pulso/react: ${expected}`);
});

test("install scripts, unexpected dependencies and workspace ranges fail", () =>
  expect(
    auditPackage(
      tarball(
        {},
        {
          scripts: { postinstall: "node steal.js", test: "bun test" },
          dependencies: { "@pulso/sdk": "workspace:^", "left-pad": "^1.0.0" },
        },
      ),
      "@pulso/react",
    ),
  ).toEqual([
    "@pulso/react: the postinstall script would run on users' machines",
    "@pulso/react: @pulso/sdk still uses workspace:^",
    "@pulso/react: unexpected dependency left-pad; add it to ALLOWED_DEPENDENCIES after review",
  ]));

test("missing provenance, repository and license fail", () =>
  expect(
    auditPackage(tarball({}, { publishConfig: { access: "public" }, repository: undefined, license: "ISC" }), "@pulso/react"),
  ).toEqual([
    "@pulso/react: license must be MIT",
    `@pulso/react: repository.url must be git+${REPOSITORY}.git`,
    '@pulso/react: publishConfig must set access "public" and provenance true',
  ]));

test("the repository declares one version, and tags must match it", () => {
  expect(checkVersions()).toEqual([]);
  expect(checkVersions("v99.0.0")).toContain("packages/sdk/package.json: 0.1.0, expected 99.0.0 from v99.0.0");
  expect(checkVersions("release-1")).toContain("release-1: tags look like v1.2.3");
});
