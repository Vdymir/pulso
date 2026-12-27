// Release checks for everything Pulso distributes.
//
//   bun .github/ci/release.mjs check [--tag v1.2.3]   every SDK and package declares the same version (and the tag's)
//   bun .github/ci/release.mjs pack <dir>             pack every npm package into <dir> and audit each tarball
//
// The audit is the last line of defence before a package reaches users: it fails on files outside the
// package's `files` list, tests, local configuration, credentials, install scripts, unexpected
// dependencies, unresolved workspace ranges and executables that need a runtime other than Node.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
export const REPOSITORY = "https://github.com/Vdymir/pulso";

/** Every place outside package.json files that states the version a client reports or installs. */
export const VERSION_SOURCES = [
  ["packages/sdk/src/compose.ts", /name: "pulso-js", version: "([^"]+)"/],
  ["packages/mcp/src/server.ts", /export const VERSION = "([^"]+)"/],
  ["packages/native/ios/PulsoNative.podspec", /s\.version = "([^"]+)"/],
  ["packages/mcp/src/guides.ts", /dev\.pulso:pulso-kotlin:([^"]+)"/],
  ["packages/mcp/src/guides.ts", /dev\.pulso:pulso-multiplatform:([^"]+)"/],
  ["sdks/swift/Sources/Pulso/Pulso.swift", /"name": "pulso-swift", "language": "swift", "version": "([^"]+)"/],
  ["sdks/kotlin/build.gradle.kts", /^version = "([^"]+)"/m],
  ["sdks/kotlin/src/main/kotlin/dev/pulso/Pulso.kt", /\.put\("version", "([^"]+)"\)/],
  ["sdks/kotlin-compose/build.gradle.kts", /^version = "([^"]+)"/m],
  ["sdks/kotlin-multiplatform/build.gradle.kts", /^version = "([^"]+)"/m],
  ["sdks/kotlin-multiplatform/src/commonMain/kotlin/Pulso.kt", /put\("version", "([^"]+)"\)/],
  ["sdks/flutter/pubspec.yaml", /^version: (\S+)$/m],
  ["sdks/flutter/lib/pulso_sdk.dart", /'version': '([^']+)'/],
];

/** Third-party runtime dependencies each package may declare. Anything else fails the audit. */
export const ALLOWED_DEPENDENCIES = {
  "@vdymirlabs/pulso-mcp": ["@modelcontextprotocol/sdk", "zod"],
};

const FORBIDDEN_FILES = [
  [/(^|\/)(test|tests|__tests__|node_modules)\//, "test or dependency folder"],
  [/\.(test|spec)\.[cm]?[jt]sx?$/, "test file"],
  [/(^|\/)\.env(\.|$)/, "environment file"],
  [/(^|\/)(\.npmrc|\.DS_Store|bunfig\.toml|tsconfig[^/]*\.json|bench\.mjs)$/, "local configuration"],
  [/\.(pem|key|p12|pfx|jks|keystore|mobileprovision|sqlite|db)$/, "key, certificate or database"],
  [/\.tgz$/, "nested archive"],
];

/** Credentials that must never ship. Placeholders such as `pat_…` or `pk_demo` are too short to match. */
const SECRETS = [
  [/\b(?:pat|rcw|adm|sk)_[A-Za-z0-9_-]{20,}/, "Pulso secret token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\bnpm_[A-Za-z0-9]{36}\b/, "npm token"],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, "GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key"],
];

const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"];
const MAX_PACKAGE_BYTES = 2_000_000;

const read = (file) => readFileSync(join(ROOT, file), "utf8");

export const packages = () =>
  readdirSync(join(ROOT, "packages"))
    .map((dir) => `packages/${dir}`)
    .filter((dir) => statSync(join(ROOT, dir, "package.json"), { throwIfNoEntry: false }))
    .map((dir) => ({ dir, manifest: JSON.parse(read(`${dir}/package.json`)) }))
    .filter(({ manifest }) => !manifest.private);

/** Returns a list of problems: versions that differ from each other or from the tag. */
export const checkVersions = (tag) => {
  const found = [
    ...packages().map(({ dir, manifest }) => [`${dir}/package.json`, manifest.version]),
    ...VERSION_SOURCES.map(([file, pattern]) => [file, read(file).match(pattern)?.[1]]),
  ];
  const problems = found.filter(([, version]) => !version).map(([file]) => `${file}: version not found`);
  const expected = tag ? tag.replace(/^v/, "") : found[0][1];
  if (tag && !/^v\d+\.\d+\.\d+(-[\w.]+)?$/.test(tag)) problems.push(`${tag}: tags look like v1.2.3`);
  for (const [file, version] of found)
    if (version && version !== expected) problems.push(`${file}: ${version}, expected ${expected}${tag ? ` from ${tag}` : ""}`);
  return problems;
};

/**
 * SwiftPM installs from the repository's address with the manifest in the root, and everything else uses the one in
 * sdks/swift. Returns a problem when they support different systems or tools.
 */
export const checkSwiftManifests = (root = read("Package.swift"), sdk = read("sdks/swift/Package.swift")) =>
  [/^\/\/ swift-tools-version: \S+$/m, /platforms: \[[^\]]*\]/, /products: \[.*\]/]
    .filter((part) => !root.match(part)?.[0] || root.match(part)[0] !== sdk.match(part)?.[0])
    .map((part) => `Package.swift: ${root.match(part)?.[0] ?? "nothing"}, but sdks/swift has ${sdk.match(part)?.[0]}`);

/** Returns a list of problems in one packed tarball, already extracted to `dir`. */
export const auditPackage = (dir, name) => {
  const problems = [];
  const files = [];
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(relative(dir, path));
    }
  };
  walk(dir);
  let bytes = 0;
  for (const file of files) {
    for (const [pattern, what] of FORBIDDEN_FILES)
      if (pattern.test(file)) problems.push(`${name}: ${file} must not ship (${what})`);
    const content = readFileSync(join(dir, file));
    bytes += content.byteLength;
    if (/\.[cm]?[jt]sx?$/.test(file)) {
      const loader = file.endsWith("x") ? "tsx" : "ts";
      for (const { path } of new Bun.Transpiler({ loader }).scan(content).imports) {
        if (!/^\.{1,2}(?:\/|$)/.test(path)) continue;
        const target = relative(dir, resolve(dir, dirname(file), path));
        if (target === ".." || target.startsWith(".." + sep))
          problems.push(`${name}: ${file} imports outside the package: ${path}`);
      }
    }
    const text = content.toString("utf8");
    for (const [pattern, what] of SECRETS) if (pattern.test(text)) problems.push(`${name}: ${file} contains a ${what}`);
  }
  if (bytes > MAX_PACKAGE_BYTES) problems.push(`${name}: ${bytes} bytes unpacked, the limit is ${MAX_PACKAGE_BYTES}`);

  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  for (const bin of typeof manifest.bin === "string" ? [manifest.bin] : Object.values(manifest.bin ?? {})) {
    // `npx` and MCP clients run bins with whatever runtime the shebang names, and Node is the one users have.
    if (!files.includes(bin.replace(/^\.\//, "")) || !readFileSync(join(dir, bin), "utf8").startsWith("#!/usr/bin/env node\n"))
      problems.push(`${name}: ${bin} must exist and start with #!/usr/bin/env node`);
  }
  if (manifest.name !== name) problems.push(`${name}: packed as ${manifest.name}`);
  if (manifest.license !== "MIT") problems.push(`${name}: license must be MIT`);
  if (!files.includes("LICENSE")) problems.push(`${name}: LICENSE is missing`);
  if (manifest.repository?.url !== `git+${REPOSITORY}.git`)
    problems.push(`${name}: repository.url must be git+${REPOSITORY}.git`);
  if (manifest.publishConfig?.access !== "public" || manifest.publishConfig?.provenance !== true)
    problems.push(`${name}: publishConfig must set access "public" and provenance true`);
  for (const script of INSTALL_SCRIPTS)
    if (manifest.scripts?.[script]) problems.push(`${name}: the ${script} script would run on users' machines`);
  const allowed = ALLOWED_DEPENDENCIES[name] ?? [];
  for (const field of ["dependencies", "optionalDependencies"])
    for (const [dependency, range] of Object.entries(manifest[field] ?? {})) {
      if (String(range).startsWith("workspace:")) problems.push(`${name}: ${dependency} still uses ${range}`);
      if (!dependency.startsWith("@vdymirlabs/pulso") && !allowed.includes(dependency))
        problems.push(`${name}: unexpected dependency ${dependency}; add it to ALLOWED_DEPENDENCIES after review`);
    }
  if (manifest.bundleDependencies || manifest.bundledDependencies) problems.push(`${name}: bundled dependencies are not allowed`);
  return problems;
};

const run = (command, args, cwd = ROOT) => {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
  return result.stdout;
};

/** Packs every public package into `out` and returns the problems found in the tarballs. */
export const packAll = (out) => {
  mkdirSync(out, { recursive: true });
  const problems = [];
  for (const { dir, manifest } of packages()) {
    const before = new Set(readdirSync(out));
    run("bun", ["pm", "pack", "--quiet", "--destination", out], join(ROOT, dir));
    const tarball = readdirSync(out).find((file) => file.endsWith(".tgz") && !before.has(file));
    if (!tarball) {
      problems.push(`${manifest.name}: bun pm pack wrote no tarball`);
      continue;
    }
    const scratch = mkdtempSync(join(tmpdir(), "pulso-pack-"));
    try {
      run("tar", ["-xzf", join(out, tarball), "-C", scratch]);
      problems.push(...auditPackage(join(scratch, "package"), manifest.name));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    console.log(`packed ${tarball}`);
  }
  return problems;
};

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  const fail = (problems) => {
    if (!problems.length) return;
    console.error(problems.map((p) => `✗ ${p}`).join("\n"));
    process.exit(1);
  };
  if (command === "check") {
    const at = args.indexOf("--tag");
    fail([...checkVersions(at >= 0 ? args[at + 1] : undefined), ...checkSwiftManifests()]);
    console.log("✓ versions match");
  } else if (command === "pack" && args[0]) {
    fail(packAll(resolve(args[0])));
    console.log("✓ packages audited");
  } else {
    console.error("Usage: release.mjs check [--tag v1.2.3] | release.mjs pack <dir>");
    process.exit(1);
  }
}
