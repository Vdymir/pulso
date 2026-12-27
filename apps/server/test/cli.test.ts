import { describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the CLI reads and writes real files.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the CLI reads and writes real files.
import { join } from "node:path";
import { nowMillis } from "../src/util.ts";

// Runs the published CLI script. None of these cases reach a server.
const cli = (args: string[], cwd?: string) => {
  const proc = Bun.spawnSync(["bun", new URL("../../../packages/cli/index.js", import.meta.url).pathname, ...args], {
    env: { ...process.env, PULSO_API_TOKEN: "pat_test" },
    stdin: "ignore",
    ...(cwd ? { cwd } : {}),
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

describe("pulso init --only", () => {
  /** Writes the client file in a project with these dependencies. Nothing is installed. */
  const init = (only: string | null, dependencies: Record<string, string> = {}, ...flags: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "pulso-init-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies }));
      const args = ["init", "--endpoint", "https://example.invalid", "--key", "pk_demo", "--skip-install", ...flags];
      const { code, out, err } = cli([...args, ...(only === null ? [] : ["--only", only])], dir);
      const file = join(dir, "pulso.mjs");
      return { code, out, err, file: existsSync(file) ? readFileSync(file, "utf8") : null };
    } finally {
      rmSync(dir, { recursive: true });
    }
  };

  it("installs only the errors package for an app with only errors", () => {
    const { code, out, file } = init("errors");
    expect(code).toBe(0);
    expect(out).toContain("@vdymirlabs/pulso-errors\n");
    expect(file).toBe(`import { createErrors } from "@vdymirlabs/pulso-errors";

export const pulso = createErrors({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
});
`);
  });

  it("creates a client with the chosen modules, in any order", () => {
    const { out, file } = init("flags, errors");
    expect(out).toContain("@vdymirlabs/pulso\n");
    expect(file).toContain('import { createClient, errors, flags } from "@vdymirlabs/pulso/modules";');
    expect(file).toContain("  modules: [errors(), flags()],\n");
  });

  it("gives React Native its own parts without the Expo package, which brings the whole SDK", () => {
    const deps = { expo: "1", "expo-router": "1", "react-native": "1", "expo-application": "1" };
    const { out, file } = init("errors", { ...deps, "@react-native-async-storage/async-storage": "1" });
    expect(out).toContain("@vdymirlabs/pulso-errors\n");
    for (const part of ["storage: AsyncStorage,", "appState: AppState,", "version: Application.nativeApplicationVersion"])
      expect(file).toContain(part);
    expect(init("errors", { "react-native": "1" }).out).toContain("Pass a storage");
  });

  it("keeps the whole SDK for every module or none named", () => {
    const whole = init(null).file;
    expect(whole).toContain("createPulso");
    expect(init("errors,analytics,performance,flags,feedback").file).toBe(whole);
  });

  it("rejects a module that does not exist and writes nothing", () => {
    for (const only of ["errors,crashes", ","]) {
      const { code, err, file } = init(only);
      expect([code, file]).toEqual([1, null]);
      expect(err).toContain("errors,analytics,performance,flags,feedback");
    }
  });
});

describe("pulso plan check", () => {
  const file = new URL("../../../protocol/events.json", import.meta.url).pathname;
  it("rejects invalid windows and unsupported commands before contacting a server", () => {
    const args = ["--endpoint", "https://example.invalid", "--app", "demo", "--file", file];
    expect(cli(["plan", "check", ...args, "--days", "91", "--lang", "es"]).err).toContain("1 a 90");
    expect(cli(["plan", "update", ...args]).code).toBe(1);
    expect(cli(["plan", "check", ...args, "--dry-run"]).code).toBe(1);
  });

  it("checks the app with a scoped token and reserves exit 2 for strict differences", async () => {
    const requests: unknown[] = [];
    let driftEvents = 1;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        requests.push([req.method, new URL(req.url).pathname, req.headers.get("authorization"), await req.json()]);
        return Response.json({ summary: { driftEvents, missingEvents: 0, unexpectedEvents: 0 } });
      },
    });
    try {
      const run = async (...flags: string[]) => {
        const proc = Bun.spawn(
          [
            "bun",
            new URL("../../../packages/cli/index.js", import.meta.url).pathname,
            "plan",
            "check",
            "--endpoint",
            server.url.href,
            "--app",
            "-demo",
            "--file",
            file,
            ...flags,
          ],
          { env: { ...process.env, PULSO_API_TOKEN: "pat_test" }, stdout: "pipe", stderr: "pipe" },
        );
        const out = await new Response(proc.stdout).text();
        expect(JSON.parse(out).summary.driftEvents).toBe(driftEvents);
        return proc.exited;
      };
      expect(await run()).toBe(0);
      expect(await run("--strict")).toBe(2);
      driftEvents = 0;
      expect(await run("--strict", "--days", "7")).toBe(0);
      const plan = await Bun.file(file).json();
      expect(requests).toEqual(
        [30, 30, 7].map((days) => ["POST", "/api/apps/-demo/plan-check", "Bearer pat_test", { plan, days }]),
      );
    } finally {
      await server.stop(true);
    }
  });

  it("shows why the server rejected a plan and keeps exit 1", async () => {
    const detail = "plan.Bad: Use a lowercase letter, then lowercase letters, digits or underscores, up to 120";
    let status = 400;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        status === 400 ? Response.json({ error: "Invalid tracking plan", detail }, { status }) : new Response("oops", { status }),
    });
    try {
      const run = async () => {
        const proc = Bun.spawn(
          [
            "bun",
            new URL("../../../packages/cli/index.js", import.meta.url).pathname,
            "plan",
            "check",
            "--endpoint",
            server.url.href,
            "--app",
            "demo",
            "--file",
            file,
          ],
          { env: { ...process.env, PULSO_API_TOKEN: "pat_test" }, stdout: "pipe", stderr: "pipe" },
        );
        const [out, err, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return { out, err: err.trim(), code };
      };
      expect(await run()).toEqual({ out: "", err: `Plan check failed (HTTP 400): Invalid tracking plan: ${detail}`, code: 1 });
      // A body without { error, detail } keeps the plain message.
      status = 500;
      expect(await run()).toEqual({ out: "", err: "Plan check failed (HTTP 500)", code: 1 });
    } finally {
      await server.stop(true);
    }
  });
});
