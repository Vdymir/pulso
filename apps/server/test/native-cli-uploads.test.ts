import { describe, expect, it } from "bun:test";
import {
  ADMIN,
  app,
  ARM64,
  BUILD_ID,
  call,
  created,
  dwarf,
  library,
  mapping,
  setup,
  strippedLibrary,
  tempDir,
  TOOLCHAIN_TEST_TIMEOUT_MS,
  X86_64,
} from "./helpers/native.ts";

/** Serves the app on a local port for the CLI, and runs the CLI against it. */
const withCli = async (
  run: (cli: (args: string[]) => Promise<{ code: number; text: string }>, endpoint: string) => Promise<void>,
) => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const url = new URL(req.url);
      return app.request(url.pathname + url.search, { method: req.method, headers: req.headers, body: await req.arrayBuffer() });
    },
  });
  // Asynchronous, so this process keeps serving the CLI's requests.
  const cli = async (args: string[]) => {
    const proc = Bun.spawn(["bun", new URL("../../../packages/cli/index.js", import.meta.url).pathname, ...args], {
      env: { ...process.env, PULSO_API_TOKEN: ADMIN },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, text: out + err };
  };
  try {
    await run(cli, `http://127.0.0.1:${server.port}`);
  } finally {
    void server.stop(true);
  }
};

describe("CLI uploads", () => {
  it(
    "uploads every ELF file of a folder and skips other files",
    async () => {
      await setup();
      const dir = await tempDir("cli-elf");
      await Bun.write(`${dir}/symbols/app.android-arm64.symbols`, library, { createPath: true });
      await Bun.write(`${dir}/lib/arm64-v8a/libcheckout.so`, strippedLibrary, { createPath: true });
      await Bun.write(`${dir}/lib/arm64-v8a/README.txt`, "not a library");
      try {
        await withCli(async (cli, endpoint) => {
          const empty = await cli([
            "upload-symbols",
            "--endpoint",
            endpoint,
            "--app",
            created.id,
            "--file",
            `${dir}/lib/arm64-v8a/README.txt`,
          ]);
          expect(empty.code).toBe(1);
          expect(empty.text).toContain("No ELF symbol file found");
          const out = await cli(["upload-symbols", "--endpoint", endpoint, "--app", created.id, "--file", dir]);
          expect(out.code).toBe(0);
          // Both files carry the same build ID, so the second upload replaces the first.
          expect(out.text).toContain(`Symbols saved: libcheckout.so (arm64 ${BUILD_ID}, no debug info)`);
          expect(out.text).toContain(`Symbols saved: app.android-arm64.symbols (arm64 ${BUILD_ID})`);
          const files = (await call(`/api/apps/${created.id}/debug-files`)).body.files as { kind: string; name: string }[];
          expect(files).toEqual([expect.objectContaining({ kind: "elf", name: "app.android-arm64.symbols" })]);
        });
      } finally {
        await Bun.$`rm -rf ${dir}`.quiet();
      }
    },
    TOOLCHAIN_TEST_TIMEOUT_MS,
  );

  it("uploads an R8 mapping and every DWARF file of a .dSYM bundle", async () => {
    await setup();
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const url = new URL(req.url);
        return app.request(url.pathname + url.search, {
          method: req.method,
          headers: req.headers,
          body: await req.arrayBuffer(),
        });
      },
    });
    const dir = await tempDir("cli");
    await Bun.write(`${dir}/MyApp.app.dSYM/Contents/Resources/DWARF/Checkout`, dwarf, { createPath: true });
    await Bun.write(`${dir}/mapping.txt`, mapping);
    // Asynchronous, so this process keeps serving the CLI's requests.
    const cli = async (args: string[]) => {
      const proc = Bun.spawn(["bun", new URL("../../../packages/cli/index.js", import.meta.url).pathname, ...args], {
        env: { ...process.env, PULSO_API_TOKEN: ADMIN },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { code, text: out + err };
    };
    try {
      const endpoint = `http://127.0.0.1:${server.port}`;
      const missing = await cli([
        "upload-mapping",
        "--endpoint",
        endpoint,
        "--app",
        created.id,
        "--release",
        "1.4.0",
        "--file",
        `${dir}/mapping.txt`,
      ]);
      expect(missing.code).toBe(1);
      expect(missing.text).toContain("--build");
      const r8 = await cli([
        "upload-mapping",
        ...["--endpoint", endpoint, "--app", created.id, "--release", "1.4.0", "--build", "42", "--file", `${dir}/mapping.txt`],
      ]);
      expect(r8.text).toContain("R8 mapping saved for 1.4.0 (42) · pg_map_id b4fae0a69716");
      const dsym = await cli(["upload-dsym", "--endpoint", endpoint, "--app", created.id, "--file", dir, "--lang", "es"]);
      expect(dsym.text).toContain(`dSYM guardado: Checkout (x86_64 ${X86_64}, arm64 ${ARM64})`);
      const files = (await call(`/api/apps/${created.id}/debug-files`)).body.files as { kind: string }[];
      expect(files.map((f) => f.kind).sort()).toEqual(["dsym", "dsym", "r8"]);
    } finally {
      void server.stop(true);
      await Bun.$`rm -rf ${dir}`.quiet();
    }
  });
});
