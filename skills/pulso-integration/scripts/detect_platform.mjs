#!/usr/bin/env node
// Detect which Pulso SDK fits a project. No dependencies; Node.js 18+.
// Usage: node detect_platform.mjs [projectDir] [--json]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const root = resolve(args.find((a) => !a.startsWith("--")) ?? ".");
if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error("Not a directory: " + root);
  process.exit(1);
}

const SKIP = new Set([
  "node_modules",
  ".git",
  ".hg",
  "build",
  "dist",
  "out",
  "Pods",
  "DerivedData",
  ".build",
  ".dart_tool",
  ".gradle",
  ".idea",
  ".vscode",
  ".expo",
  ".next",
  "vendor",
  "target",
  "coverage",
]);
const MAX_DEPTH = 3;

const REFERENCES = {
  "expo-router": "references/expo-react-native.md",
  expo: "references/expo-react-native.md",
  "react-native": "references/expo-react-native.md",
  "web-react": "references/javascript.md",
  javascript: "references/javascript.md",
  node: "references/javascript.md",
  swift: "references/swift.md",
  android: "references/android.md",
  flutter: "references/flutter.md",
  kmp: "references/kmp.md",
};

const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const list = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** Returns { found: [{ id, evidence }], stop } for a single directory. */
function inspect(dir) {
  const entries = list(dir);
  const names = new Set(entries.map((e) => e.name));
  const found = [];
  let stop = false; // Do not descend: ios/ and android/ folders are host shells.

  if (names.has("pubspec.yaml")) {
    const pubspec = read(join(dir, "pubspec.yaml"));
    if (/^\s+flutter:\s*\n\s+sdk:\s*flutter/m.test(pubspec) || /^flutter:/m.test(pubspec)) {
      found.push({ id: "flutter", evidence: "pubspec.yaml depends on Flutter" });
      stop = true;
    } else {
      found.push({ id: "dart", evidence: "pubspec.yaml without Flutter (no Pulso SDK for plain Dart)" });
    }
  }

  if (names.has("package.json")) {
    let pkg = {};
    try {
      pkg = JSON.parse(read(join(dir, "package.json")));
    } catch {
      // An unreadable package.json counts as one without dependencies.
    }
    const deps = { ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.dependencies };
    if (deps.expo && deps["expo-router"]) {
      found.push({ id: "expo-router", evidence: "package.json has expo and expo-router" });
      stop = true;
    } else if (deps.expo) {
      found.push({ id: "expo", evidence: "package.json has expo (no expo-router)" });
      stop = true;
    } else if (deps["react-native"]) {
      found.push({ id: "react-native", evidence: "package.json has react-native" });
      stop = true;
    } else if (deps.react || deps.next || deps["react-dom"]) {
      found.push({ id: "web-react", evidence: "package.json has react" });
    } else if (Object.keys(deps).length || pkg.name) {
      const browser = ["vite", "vue", "svelte", "@angular/core", "astro", "webpack"].some((d) => deps[d]);
      found.push({
        id: browser ? "javascript" : "node",
        evidence: browser ? "package.json with a web bundler/framework" : "package.json without a UI framework",
      });
    }
    if (names.has("app.json") && !deps.expo) {
      const app = read(join(dir, "app.json"));
      if (/"expo"\s*:/.test(app)) found.push({ id: "expo", evidence: "app.json has an expo section" });
    }
  }

  const gradleFiles = entries.filter((e) => e.isFile() && /^(build|settings)\.gradle(\.kts)?$/.test(e.name)).map((e) => e.name);
  if (gradleFiles.length) {
    const text = gradleFiles.map((f) => read(join(dir, f))).join("\n");
    if (/kotlin\(\s*["']multiplatform["']\s*\)|org\.jetbrains\.kotlin\.multiplatform|kotlinMultiplatform/.test(text)) {
      found.push({ id: "kmp", evidence: gradleFiles.join(", ") + " uses Kotlin Multiplatform" });
    }
    if (/com\.android\.(application|library)|androidApplication|androidLibrary|^\s*android\s*\{/m.test(text)) {
      found.push({ id: "android", evidence: gradleFiles.join(", ") + " uses the Android Gradle plugin" });
    }
  }

  if (names.has("Package.swift")) {
    found.push({ id: "swift", evidence: "Package.swift" });
  }
  const xcode = entries.find((e) => e.isDirectory() && /\.(xcodeproj|xcworkspace)$/.test(e.name));
  if (xcode) found.push({ id: "swift", evidence: xcode.name });

  return { found, stop };
}

const results = [];
function walk(dir, depth) {
  const { found, stop } = inspect(dir);
  const seen = new Set();
  for (const f of found) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    results.push({ dir: relative(root, dir) || ".", platform: f.id, reference: REFERENCES[f.id] ?? null, evidence: f.evidence });
  }
  if (stop || depth >= MAX_DEPTH) return;
  for (const entry of list(dir)) {
    if (!entry.isDirectory() || SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
    if (/\.(xcodeproj|xcworkspace|xcassets|lproj)$/.test(entry.name)) continue;
    walk(join(dir, entry.name), depth + 1);
  }
}
walk(root, 0);

if (asJson) {
  console.log(JSON.stringify({ root, results }, null, 2));
} else if (!results.length) {
  console.log("No supported platform detected in " + basename(root) + ". Ask the user which platform the app uses.");
  process.exitCode = 2;
} else {
  console.log("Detected platforms in " + root + ":");
  for (const r of results) {
    console.log(`- ${r.platform.padEnd(12)} ${r.dir.padEnd(28)} ${r.evidence}${r.reference ? " -> " + r.reference : ""}`);
  }
}
