import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mobile } from "@e2e-dev/mobile";
import type { E2EConfig } from "e2e";

// Every report has the hash of this file and of the test, so it says which test ran. `pulso regression record` needs it.
const hash = createHash("sha256");
for (const name of ["e2e.config.ts", "tests/regression.e2e.ts"])
  hash
    .update(name + "\0")
    .update(readFileSync(new URL(name, import.meta.url)))
    .update("\0");

export default {
  projectId: "pulso-regression-" + hash.digest("hex"),
  tests: ["tests/regression.e2e.ts"],
  targets: [{ name: "ios", engine: mobile({ platform: "ios" }), app: { bundleId: "com.example.shop" } }],
  // A single attempt, without a model or its recordings. A retry could hide a failure.
  retries: 0,
  workers: 1,
  cache: "off",
  // Metro may still be bundling the app when the first step starts.
  actionTimeout: 60_000,
  assertionTimeout: 10_000,
  timeout: 300_000,
} satisfies E2EConfig;
