import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const types = {
  string: ["string", "String", "String", "String"],
  number: ["number", "Double", "Double", "double"],
  boolean: ["boolean", "Bool", "Boolean", "bool"],
};
function validate(key) {
  if (!/^[a-z][a-z0-9_]{0,119}$/.test(key)) throw Error("Invalid identifier: " + key);
}
function entries(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw Error("Expected an object");
  return Object.entries(obj);
}

export function generate(registry) {
  const output = {
    "events.ts": "",
    "Events.swift": "import Pulso\n\npublic extension Pulso {\n",
    "Events.kt": "package dev.pulso.events\n\nimport dev.pulso.Pulso\n\n",
    "SharedEvents.kt": "package dev.pulso.events\n\nimport dev.pulso.shared.Pulso\nimport kotlinx.serialization.json.*\n\n",
    "events.dart": "import 'package:pulso_sdk/pulso_sdk.dart';\n\nextension PulsoEvents on Pulso {\n",
  };
  for (const [name, props] of entries(registry)) {
    validate(name);
    const fields = entries(props);
    for (const [key, type] of fields) {
      validate(key);
      if (typeof type !== "string" || !Object.hasOwn(types, type)) throw Error("Invalid type for " + key);
    }
    const join = (fn, sep = ", ") => fields.map(([k, t]) => fn(k, types[t])).join(sep);
    const method = "track_" + name;
    const args = (i) => join((k, t) => "p_" + k + ": " + t[i]);
    const map = join((k) => '"' + k + '": p_' + k);
    const pair = join((k) => '"' + k + '" to p_' + k);
    const puts = join((k) => 'put("' + k + '", p_' + k + ")", "\n    ");
    const dart = join((k, t) => "required " + t[3] + " p_" + k);
    output["events.ts"] +=
      `export function ${method}(client: { track(name: string, props: Record<string, string | number | boolean>): void }${fields.length ? ", " + args(0) : ""}) {
  client.track("${name}", {${map}});
}
`;
    output["Events.swift"] += `  func ${method}(${args(1)}) { track("${name}", [${map || ":"}]) }\n`;
    output["Events.kt"] += `fun Pulso.${method}(${args(2)}) = track("${name}", mapOf(${pair}))\n`;
    output["SharedEvents.kt"] += `fun Pulso.${method}(${args(2)}) = track("${name}", buildJsonObject {
    ${puts}
})
`.replace(/ +\n/g, "\n");
    output["events.dart"] += `  void ${method}(${dart ? "{" + dart + "}" : ""}) => track("${name}", {${map}});\n`;
  }
  output["Events.swift"] += "}\n";
  output["events.dart"] += "}\n";
  return output;
}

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
