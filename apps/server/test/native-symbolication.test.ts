import { describe, expect, it } from "bun:test";
import { openDb } from "../src/db.ts";
import {
  appleStack,
  ARM64,
  BUILD_ID,
  call,
  crash,
  created,
  dartStack,
  LIBC,
  library,
  llvm,
  obfuscated,
  setup,
  SYSTEM,
  tempDir,
  tombstoneStack,
  toolchain,
  TOOLCHAIN_TEST_TIMEOUT_MS,
  uploadDsym,
  uploadElf,
  uploadMapping,
} from "./helpers/native.ts";

describe("native symbolication", () => {
  it("keeps the raw stack and explains what is missing", async () => {
    await setup();
    const unbuilt = await crash(obfuscated, { platform: "android", appVersion: "1.4.0" });
    expect(unbuilt.symbolication).toMatchObject({ kind: "r8", status: "missing_build", release: "1.4.0", build: null });
    expect(unbuilt.stack).toBe(obfuscated);
    const android = await crash(obfuscated, { platform: "android", appVersion: "1.4.0", buildNumber: "42" }, "a");
    expect(android.symbolication.status).toBe("missing_debug_files");
    await uploadMapping("1.4.0", "42");
    const again = (await call(`/api/apps/${created.id}/issues/${android.issue_id}`)).body.latest;
    // Without a toolchain the stack stays as sent, and the answer is not cached so it resolves once tools exist.
    expect(again.symbolication.status).toBe("toolchain_unavailable");
    expect(again.stack).toBe(obfuscated);
    expect(again.rawStack).toBe(obfuscated);
    const apple = await crash(appleStack, { platform: "ios", appVersion: "1.4.0" }, "MetricKitCrash");
    expect(apple.symbolication).toMatchObject({ kind: "dsym", status: "missing_debug_files" });
    const native = await crash(tombstoneStack, { platform: "android", appVersion: "1.4.0" }, "AndroidNativeCrash");
    expect(native.symbolication).toMatchObject({ kind: "elf", status: "missing_debug_files" });
    const dart = await crash(dartStack, { platform: "android", appVersion: "1.4.0" }, "StateError");
    expect(dart.symbolication).toMatchObject({ kind: "elf", status: "missing_debug_files" });
    // JavaScript stacks keep using source maps.
    const js = await crash("TypeError: x\n    at pay (index.bundle:1:2)", { platform: "ios", appVersion: "1.4.0" }, "TypeError");
    expect(js.symbolication).toBeNull();
  });

  it.skipIf(!toolchain.retrace)(
    "retraces Android stacks only with the mapping of the exact build",
    async () => {
      await setup(toolchain);
      await uploadMapping("1.4.0", "41");
      const other = await crash(obfuscated, { platform: "android", appVersion: "1.4.0", buildNumber: "42" });
      expect(other.symbolication.status).toBe("missing_debug_files");
      await uploadMapping("1.4.0", "42");
      const latest = (await call(`/api/apps/${created.id}/issues/${other.issue_id}`)).body.latest;
      expect(latest.symbolication).toMatchObject({ kind: "r8", status: "symbolicated", release: "1.4.0", build: "42" });
      expect(latest.stack).toContain("at dev.pulso.sample.Checkout.pay(Checkout.java:8)");
      expect(latest.stack).toContain("at dev.pulso.sample.Main.main(Main.java:6)");
      expect(latest.rawStack).toBe(obfuscated);
    },
    TOOLCHAIN_TEST_TIMEOUT_MS,
  );

  it.skipIf(!toolchain.symbolizer)(
    "symbolicates Apple frames by Mach-O UUID and lists images without a dSYM",
    async () => {
      await setup(toolchain);
      await uploadDsym();
      const latest = await crash(appleStack, { platform: "ios", appVersion: "1.4.0" }, "MetricKitCrash");
      expect(latest.symbolication).toMatchObject({ kind: "dsym", status: "partial", missing: [`libdyld.dylib ${SYSTEM}`] });
      const lines = latest.stack.split("\n");
      expect(lines[0]).toBe("MetricKitCrash: EXC_BAD_ACCESS (SIGSEGV)");
      expect(lines[1]).toBe("  at capture (checkout.c:7) in Checkout + 0x4b4");
      // Return addresses resolve to the call site, not the line after it.
      expect(lines[2]).toBe("  at total (checkout.c:16) in Checkout + 0x474");
      expect(lines[3]).toBe("  at pay (checkout.c:21) in Checkout + 0x588");
      expect(lines[4]).toBe("  at main (checkout.c:25) in Checkout + 0x5d8");
      expect(lines[5]).toBe(`  at libdyld.dylib + 0x1a2c {${SYSTEM}}`);
      expect(latest.rawStack).toBe(appleStack);
    },
    TOOLCHAIN_TEST_TIMEOUT_MS,
  );

  it.skipIf(!toolchain.symbolizer)(
    "does not use a dSYM from another build of the same app",
    async () => {
      await setup(toolchain);
      await uploadDsym();
      const otherBuild = appleStack.replaceAll(ARM64, "11111111-2222-3333-4444-555555555555");
      const latest = await crash(otherBuild, { platform: "ios", appVersion: "1.4.0" }, "MetricKitCrash");
      expect(latest.symbolication.status).toBe("missing_debug_files");
      expect(latest.stack).toBe(otherBuild);
    },
    TOOLCHAIN_TEST_TIMEOUT_MS,
  );
});

describe("ELF and Dart symbolication", () => {
  it.skipIf(!llvm)(
    "symbolicates tombstone frames by build ID and keeps system libraries as the device named them",
    async () => {
      await setup(toolchain);
      const before = await crash(tombstoneStack, { platform: "android", appVersion: "1.4.0" }, "AndroidNativeCrash");
      expect(before.symbolication).toMatchObject({ kind: "elf", status: "missing_debug_files" });
      expect(before.symbolication.missing).toEqual([`libcheckout.so ${BUILD_ID}`, `libc.so ${LIBC}`]);
      await uploadElf();
      const latest = (await call(`/api/apps/${created.id}/issues/${before.issue_id}`)).body.latest;
      expect(latest.symbolication).toMatchObject({ kind: "elf", status: "partial", missing: [`libc.so ${LIBC}`] });
      expect(latest.stack.split("\n")).toEqual([
        "  at charge (checkout.c:3) in libcheckout.so + 0x604",
        // Tombstone addresses of callers already point at the call, so they are not adjusted again.
        "  at pay (checkout.c:5) in libcheckout.so + 0x628",
        "  at checkout (checkout.c:9) in libcheckout.so + 0x664",
        `  at libc.so + 0x552cc {${LIBC}} (__libc_init+116)`,
      ]);
      expect(latest.rawStack).toBe(tombstoneStack);
    },
    TOOLCHAIN_TEST_TIMEOUT_MS,
  );

  it.skipIf(!llvm)(
    "symbolicates Dart stacks from the build ID of the trace and the call before each return address",
    async () => {
      await setup(toolchain);
      await uploadElf(library, "app.android-arm64.symbols");
      const latest = await crash(dartStack, { platform: "android", appVersion: "1.4.0" }, "StateError");
      expect(latest.symbolication).toMatchObject({ kind: "elf", status: "symbolicated", missing: [] });
      const lines = latest.stack.split("\n");
      expect(lines.slice(0, 6)).toEqual(dartStack.split("\n").slice(0, 6));
      expect(lines.slice(6)).toEqual([
        "    #00 charge (checkout.c:3)",
        "    #01 pay (checkout.c:5)",
        "    #02 checkout (checkout.c:9)",
      ]);
      // A trace from another build is not resolved with this file.
      const other = await crash(dartStack.replaceAll(BUILD_ID, "ab".repeat(20)), { platform: "android" }, "RangeError");
      expect(other.symbolication).toMatchObject({
        kind: "elf",
        status: "missing_debug_files",
        missing: [`Dart ${"ab".repeat(20)}`],
      });
      expect(other.stack).toBe(dartStack.replaceAll(BUILD_ID, "ab".repeat(20)));
    },
    TOOLCHAIN_TEST_TIMEOUT_MS,
  );

  it("keeps debug files when it widens an older database for ELF files", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const dir = await tempDir("elf");
    try {
      const old = new DatabaseSync(`${dir}/pulso.db`);
      old.exec(`CREATE TABLE apps (id TEXT PRIMARY KEY);
        INSERT INTO apps VALUES ('a');
        CREATE TABLE debug_files (
          id TEXT PRIMARY KEY,
          app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('r8', 'dsym')),
          key TEXT NOT NULL,
          name TEXT NOT NULL,
          release TEXT, build TEXT, uuid TEXT, arch TEXT, text_vmaddr TEXT, map_id TEXT,
          size INTEGER NOT NULL, sha256 TEXT NOT NULL, uploaded_at INTEGER NOT NULL,
          payload BLOB NOT NULL,
          UNIQUE (app_id, kind, key)
        );
        INSERT INTO debug_files VALUES ('f1', 'a', 'r8', '1.0\n1', 'mapping.txt', '1.0', '1', NULL, NULL, NULL, 'm', 3, 'sha', 1, x'616263');`);
      old.close();
      const db = openDb(`${dir}/pulso.db`);
      expect(db.prepare("SELECT id, kind, payload FROM debug_files").all()).toEqual([
        { id: "f1", kind: "r8", payload: new Uint8Array([97, 98, 99]) },
      ]);
      db.prepare(
        "INSERT INTO debug_files (id, app_id, kind, key, name, size, sha256, uploaded_at, payload) VALUES ('f2', 'a', 'elf', 'b', 'x.so', 1, 's', 1, x'00')",
      ).run();
      const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'debug_files'").all();
      expect(indexes.map((i: any) => i.name)).toEqual(expect.arrayContaining(["debug_files_uuid", "debug_files_build"]));
      db.close();
      // A second start leaves the widened table alone.
      openDb(`${dir}/pulso.db`).close();
    } finally {
      await Bun.$`rm -rf ${dir}`.quiet();
    }
  });
});
