import { describe, expect, it } from "bun:test";
import { nowMillis } from "../src/util.ts";

// Runs the published CLI script. None of these cases reach a server.
const cli = (args: string[]) => {
  const proc = Bun.spawnSync(["bun", new URL("../../../packages/cli/index.js", import.meta.url).pathname, ...args], {
    env: { ...process.env, PULSO_API_TOKEN: "pat_test" },
    stdin: "ignore",
  });
  return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
};

const COMMANDS = ["init", "upload-map", "upload-mapping", "upload-dsym"];

describe("pulso CLI usage", () => {
  it("prints every command for no arguments, --help and -h", () => {
    for (const args of [[], ["--help"], ["-h"], ["--lang", "es", "--help"]]) {
      const { code, out, err } = cli(args);
      expect(code).toBe(0);
      expect(err).toBe("");
      for (const name of COMMANDS) expect(out).toContain(`pulso ${name} `);
      expect(out).toContain("PULSO_API_TOKEN");
    }
  });

  it("keeps Spanish placeholders out of the English usage", () => {
    const english = cli(["--help"]).out;
    expect(english).toContain("--release VERSION_OR_UPDATE_ID");
    expect(english).not.toMatch(/VERSION_O_|ruta|Las subidas/);
    const spanish = cli(["--lang", "es", "--help"]).out;
    expect(spanish).toContain("--release VERSION_O_UPDATE_ID");
    expect(spanish).toContain("Las subidas leen PULSO_API_TOKEN");
  });

  it("prints only the requested command for <command> --help", () => {
    for (const name of COMMANDS) {
      const { code, out } = cli([name, "--help"]);
      expect(code).toBe(0);
      const lines = out.split("\n").filter((line) => line.startsWith("pulso "));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toStartWith(`pulso ${name} `);
      expect(out.includes("PULSO_API_TOKEN")).toBe(name !== "init");
    }
  });

  it("fails for an unknown command or flag", () => {
    expect(cli(["deploy"]).code).toBe(1);
    expect(cli(["deploy", "--help"]).code).toBe(1);
  });

  it("reports a bad flag in one line, then the command's usage, without a stack trace", () => {
    const cases: [string[], string][] = [
      [["init", "--bogus"], "Unknown flag: --bogus"],
      [["upload-dsym", "--nope"], "Unknown flag: --nope"],
      [["upload-dsym", "--nope", "--lang", "es"], "Opción desconocida: --nope"],
      [["init", "-x"], "Unknown flag: -x"],
      [["init", "--endpoint"], "--endpoint needs a value"],
      [["upload-mapping", "--endpoint", "--app", "app_1"], "--endpoint needs a value"],
      [["upload-map", "--lang", "es", "--release"], "--release necesita un valor"],
      [["init", "--test=yes"], "--test does not take a value"],
    ];
    for (const [args, message] of cases) {
      const { code, out, err } = cli(args);
      expect(code).toBe(1);
      expect(out).toBe("");
      const [first, ...usage] = err.trimEnd().split("\n");
      expect(first).toBe(message);
      expect(usage[0]).toStartWith(`pulso ${args[0]} `);
      expect(usage.filter((line) => line.startsWith("pulso "))).toHaveLength(1);
      expect(err).not.toContain("ERR_PARSE_ARGS");
    }
    // Without a command, every command's usage follows the error.
    const { code, err } = cli(["--bogus"]);
    expect(code).toBe(1);
    for (const name of COMMANDS) expect(err).toContain(`pulso ${name} `);
  });

  it("prints what upload-map --dry-run would upload without sending it", async () => {
    const map = `${(await import("node:os")).tmpdir()}/pulso-cli-${nowMillis()}.map`;
    await Bun.write(map, JSON.stringify({ version: 3, sources: ["App.tsx"], names: [], mappings: "AAAA" }));
    // Nothing listens on port 9, so a real request would fail.
    const args = ["upload-map", "--endpoint", "http://127.0.0.1:9", "--app", "app_1", "--release", "1.4.0", "--platform", "ios"];
    const english = cli([...args, "--file", "main.jsbundle", "--map", map, "--dry-run"]);
    expect(english.code).toBe(0);
    expect(english.out).toBe(`Would upload ${map} for main.jsbundle (ios 1.4.0)\n`);
    expect(cli([...args, "--file", "main.jsbundle", "--map", map, "--dry-run", "--lang", "es"]).out).toBe(
      `Se subiría ${map} para main.jsbundle (ios 1.4.0)\n`,
    );
  });

  it("accepts an app ID that starts with a dash", async () => {
    // App IDs are base64url, so about one in 64 starts with "-".
    const map = `${(await import("node:os")).tmpdir()}/pulso-cli-dash-${nowMillis()}.map`;
    await Bun.write(map, JSON.stringify({ version: 3, sources: ["App.tsx"], names: [], mappings: "AAAA" }));
    const args = ["--endpoint", "http://127.0.0.1:9", "--release", "1.4.0", "--platform", "ios", "--file", "main.jsbundle"];
    for (const id of ["-Xb3kQ9z_a1c", "--Xb3kQ9z_a1"]) {
      const { code, out, err } = cli(["upload-map", "--app", id, ...args, "--map", map, "--dry-run"]);
      expect(err).toBe("");
      expect(code).toBe(0);
      expect(out).toBe(`Would upload ${map} for main.jsbundle (ios 1.4.0)\n`);
    }
    // A flag after --app is still a missing value, not an app ID.
    const missing = cli(["upload-map", "--app", "--release", "1.4.0"]);
    expect(missing.code).toBe(1);
    expect(missing.err.split("\n")[0]).toBe("--app needs a value");
  });
});
