import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { generate } from "./generate-events.mjs";
export { generate };

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input = "protocol/events.json", dir = "examples/generated"] = process.argv.slice(2).filter((arg) => arg !== "--check");
  const files = generate(JSON.parse(readFileSync(input, "utf8")));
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
