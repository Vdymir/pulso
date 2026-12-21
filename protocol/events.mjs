import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { generate } from "./generate-events.mjs";
import { isReservedEvent, reservedWarnings } from "./reserved.mjs";
export { generate, isReservedEvent, reservedWarnings };

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = new Set(["--check", "--strict"]);
  const [input = "protocol/events.json", dir = "examples/generated"] = process.argv.slice(2).filter((arg) => !flags.has(arg));
  const registry = JSON.parse(readFileSync(input, "utf8"));
  const files = generate(registry);
  // Warnings go to stderr and never change the generated files. --strict turns them into a failure before writing.
  const warnings = reservedWarnings(registry);
  for (const warning of warnings) console.warn("warning: " + warning);
  if (warnings.length && process.argv.includes("--strict")) {
    console.error(`${warnings.length} warning(s) about reserved events; --strict treats them as errors.`);
    process.exit(1);
  }
  for (const [name, content] of Object.entries(files)) {
    const path = resolve(dir, name);
    if (process.argv.includes("--check")) {
      if (readFileSync(path, "utf8") !== content) throw Error("Stale file: " + path);
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
  }
}
