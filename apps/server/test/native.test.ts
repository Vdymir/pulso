import { beforeEach, describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { nowMillis, shortId } from "../src/util.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { isDsym, parseAtos, parseElf, parseLlvm, parseMachO, parseR8, resolveToolchain, type Toolchain } from "../src/native.ts";

// Fixtures come from the real toolchains; fixtures/native/generate.sh rebuilds them.
const fixture = (path: string) => Bun.file(new URL(`./fixtures/native/${path}`, import.meta.url));
const mapping = await fixture("r8/mapping.txt").text();
const obfuscated = await fixture("r8/trace.txt").text();
const dwarf = await fixture("apple/Checkout.dwarf").bytes();
const library = await fixture("elf/libcheckout.so").bytes();
const strippedLibrary = await fixture("elf/libcheckout-stripped.so").bytes();

/**
 * Makes a new, empty folder for one test. A name taken from the clock is not enough: test runs that share the
 * machine's temporary folder can start in the same millisecond, and then one run deletes the other's files.
 */
const tempDir = async (name: string) => {
  const dir = `${tmpdir()}/pulso-${name}-${shortId()}`;
  await Bun.$`mkdir -p ${dir}`.quiet();
  return dir;
};

const ARM64 = "7240C87C-8BC8-3118-B7EA-C4EDE7C9382A";
const X86_64 = "0ABCAD89-C1F5-3DA6-BA91-4C61921D5D4F";
const SYSTEM = "0B1B2C3D-4E5F-4061-8293-A4B5C6D7E8F9";
// Offsets the fixture program printed for its own arm64 frames (dladdr base to return address).
const appleStack = [
  "MetricKitCrash: EXC_BAD_ACCESS (SIGSEGV)",
  `  at Checkout + 0x4b4 {${ARM64}}`,
  `  at Checkout + 0x474 {${ARM64}}`,
  `  at Checkout + 0x588 {${ARM64}}`,
  `  at Checkout + 0x5d8 {${ARM64}}`,
  `  at libdyld.dylib + 0x1a2c {${SYSTEM}}`,
].join("\n");

// The fixture library's GNU build ID, and the stack the Android SDKs build from a real tombstone of a crash in
// it (protocol/fixtures/tombstones/segv.pb): the faulting load in charge(), then the call instructions in pay()
// and checkout(), already adjusted by the device's unwinder.
const BUILD_ID = "dbfdf43ad8cb33430e9a822e9146121d2cce4a4f";
const LIBC = "1b9fecf834d610f77e641f026ca7269b";
const tombstoneStack = [
  `  at libcheckout.so + 0x604 {${BUILD_ID}} (charge+12)`,
  `  at libcheckout.so + 0x628 {${BUILD_ID}} (pay+20)`,
  `  at libcheckout.so + 0x664 {${BUILD_ID}} (checkout+40)`,
  `  at libc.so + 0x552cc {${LIBC}} (__libc_init+116)`,
].join("\n");
// A Dart stack from a Flutter build with --split-debug-info, with the fixture library standing in for the
// .symbols file: Dart frames carry return addresses, so each points just after its call.
const dartStack = [
  "*** *** *** *** *** *** *** *** *** *** *** *** *** *** *** ***",
  "pid: 4021, tid: 4057, name 1.ui",
  "os: android arch: arm64 comp: yes sim: no",
  `build_id: '${BUILD_ID}'`,
  "isolate_dso_base: 7a0f200000, vm_dso_base: 7a0f200000",
  "isolate_instructions: 7a0f2b4000, vm_instructions: 7a0f2a0000",
  "    #00 abs 0000007a0f200605 virt 0000000000000605 _kDartIsolateSnapshotInstructions+0x605",
  "    #01 abs 0000007a0f20062c virt 000000000000062c _kDartIsolateSnapshotInstructions+0x62c",
  "    #02 abs 0000007a0f200668 virt 0000000000000668 _kDartIsolateSnapshotInstructions+0x668",
].join("\n");

const toolchain = resolveToolchain(process.env);
// atos reads only Mach-O files, so ELF and Dart symbolication needs llvm-symbolizer.
const llvm = toolchain.symbolizer?.kind === "llvm";
// These tests start the real toolchains (a JVM for retrace, llvm-symbolizer). A cold CI runner can take
// longer than bun's 5 s default for the first call; the server gives each tool 20 s.
const TOOLCHAIN_TEST_TIMEOUT_MS = 30_000;
const ADMIN = "adm_test";
let app: ReturnType<typeof createApp>;
let created: { id: string; publicKey: string };

const call = async (path: string, init: { method?: string; body?: RequestInit["body"]; token?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.token ?? ADMIN}` },
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
  return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
};

const setup = async (tools?: Toolchain) => {
  app = createApp(openDb(":memory:"), {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.com",
    ...(tools ? { toolchain: tools } : {}),
  });
  created = (await call("/api/apps", { method: "POST", body: JSON.stringify({ name: "Native" }) })).body;
};

let n = 0;
const crash = async (stack: string, ctx: Record<string, string>, type = "IllegalStateException") => {
  const res = await app.request(`/v1/ingest?key=${created.publicKey}`, {
    method: "POST",
    body: JSON.stringify({
      events: [
        {
          kind: "error",
          id: `e${++n}`,
          ts: nowMillis(),
          type,
          message: "Cart is empty",
          stack,
          fatal: true,
          handled: false,
          ctx,
        },
      ],
    }),
  });
  expect(((await res.json()) as { accepted: number }).accepted).toBe(1);
  const issues = (await call(`/api/apps/${created.id}/issues`)).body as { id: string; type: string }[];
  return (await call(`/api/apps/${created.id}/issues/${issues.find((i) => i.type === type)!.id}`)).body.latest;
};

const uploadMapping = (release: string, build: string, body: string = mapping, token?: string) =>
  call(`/api/apps/${created.id}/debug-files/r8?release=${release}&build=${build}`, {
    method: "PUT",
    body,
    ...(token ? { token } : {}),
  });
const uploadElf = (body: Uint8Array = library, name = "libcheckout.so") =>
  call(`/api/apps/${created.id}/debug-files/elf?name=${name}`, {
    method: "PUT",
    body: new Blob([body as Uint8Array<ArrayBuffer>]),
  });
const uploadDsym = (body: Uint8Array = dwarf) =>
  call(`/api/apps/${created.id}/debug-files/dsym?name=Checkout`, {
    method: "PUT",
    body: new Blob([body as Uint8Array<ArrayBuffer>]),
  });

describe("debug file parsing", () => {
  it("reads every slice of a universal dSYM with its UUID, architecture and __TEXT address", () => {
    const slices = parseMachO(dwarf);
    expect(slices.map((s) => [s.arch, s.uuid, s.textVmaddr])).toEqual([
      ["x86_64", X86_64, 0x100000000n],
      ["arm64", ARM64, 0x100000000n],
    ]);
    expect(slices.every(isDsym)).toBe(true);
    // A thin slice parses on its own and keeps its bytes for the symbolizer.
    expect(parseMachO(slices[1]!.bytes)[0]?.uuid).toBe(ARM64);
  });

  it("rejects files that only look like Mach-O, such as Java class files", () => {
    expect(parseMachO(new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x3d, 0, 0, 0, 0]))).toEqual([]);
    expect(parseMachO(new TextEncoder().encode("not a binary"))).toEqual([]);
    expect(parseMachO(dwarf.subarray(0, 40))).toEqual([]);
  });

  it("reads the build ID, architecture and debug info of ELF files", () => {
    expect(parseElf(library)).toEqual({ buildId: BUILD_ID, arch: "arm64", debugInfo: true });
    expect(parseElf(strippedLibrary)).toEqual({ buildId: BUILD_ID, arch: "arm64", debugInfo: false });
    expect(parseElf(dwarf)).toBeNull();
    expect(parseElf(new TextEncoder().encode("\x7fELF but not really"))).toBeNull();
    // Without a GNU build ID nothing could match the file to a crash.
    const noBuildId = library.slice();
    const at = Buffer.from(noBuildId).indexOf(Buffer.from(BUILD_ID, "hex"));
    noBuildId.fill(0, at - 16, at);
    expect(parseElf(noBuildId)).toBeNull();
  });

  it("recognizes R8 mappings and their map ID", () => {
    expect(parseR8(mapping)).toEqual({
      mapId: "b4fae0a69716b4e5b3efe35d340aafc9f291fbbab44ed03bdc8012f40fdcce65",
      compiler: "R8 9.6.0-alpha15",
    });
    expect(parseR8("com.example.Foo -> a:\n    void bar() -> a\n")).toEqual({ mapId: null, compiler: null });
    expect(parseR8('{"version":3}')).toBeNull();
  });

  it("parses atos and llvm-symbolizer output, including inlined frames and unknown addresses", () => {
    expect(
      parseAtos("inner (in App) (A.swift:3)\nouter (in App) (A.swift:9)\n\n0x0000000100000001\n\nsym (in App) + 12\n", 3),
    ).toEqual([
      [
        { fn: "inner", file: "A.swift", line: 3 },
        { fn: "outer", file: "A.swift", line: 9 },
      ],
      null,
      [{ fn: "sym", file: null, line: null }],
    ]);
    const llvm = [
      { Address: "0x1", Symbol: [{ FunctionName: "capture", FileName: "/src/checkout.c", Line: 7 }] },
      { Address: "0x2", Symbol: [{ FunctionName: "??", FileName: "", Line: 0 }] },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n");
    expect(parseLlvm(llvm, 2)).toEqual([[{ fn: "capture", file: "/src/checkout.c", line: 7 }], null]);
    // LLVM 19 prints a single array.
    expect(parseLlvm(`[${llvm.replace("\n", ",")}]`, 2)).toEqual(parseLlvm(llvm, 2));
  });
});

describe("debug file uploads", () => {
  beforeEach(() => setup());

  it("stores one R8 mapping per exact app version and build number", async () => {
    expect((await uploadMapping("1.4.0", "")).status).toBe(400);
    expect((await uploadMapping("1.4.0", "42", "not a mapping")).status).toBe(400);
    const first = await uploadMapping("1.4.0", "42");
    expect(first.status).toBe(200);
    expect(first.body.files[0]).toMatchObject({ kind: "r8", release: "1.4.0", build: "42" });
    // Uploading the same build again replaces it rather than adding a second candidate.
    expect((await uploadMapping("1.4.0", "42")).body.files[0].id).toBe(first.body.files[0].id);
    await uploadMapping("1.4.0", "43");
    const list = (await call(`/api/apps/${created.id}/debug-files`)).body;
    expect(list.files.map((f: { build: string }) => f.build).sort()).toEqual(["42", "43"]);
    expect(list.toolchain).toEqual({ retrace: false, symbolizer: null });
    expect(JSON.stringify(list)).not.toContain("payload");
  });

  it("accepts only dSYM DWARF files and stores each architecture by UUID", async () => {
    expect((await uploadDsym(new TextEncoder().encode("hello"))).status).toBe(400);
    const res = await uploadDsym();
    expect(res.status).toBe(200);
    expect(res.body.files.map((f: { uuid: string; arch: string }) => [f.arch, f.uuid])).toEqual([
      ["x86_64", X86_64],
      ["arm64", ARM64],
    ]);
    const files = (await call(`/api/apps/${created.id}/debug-files`)).body.files;
    expect(files).toHaveLength(2);
    expect((await call(`/api/apps/${created.id}/debug-files/${files[0].id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`/api/apps/${created.id}/debug-files/${files[0].id}`, { method: "DELETE" })).status).toBe(404);
    expect((await call(`/api/apps/${created.id}/debug-files`)).body.files).toHaveLength(1);
    const audit = (await call("/api/audit")).body;
    const actions = (audit.entries ?? audit).map((e: { action: string }) => e.action);
    expect(actions).toContain("debugfile.upload");
    expect(actions).toContain("debugfile.delete");
  });

  it("accepts only ELF files with a build ID and stores one per build ID", async () => {
    expect((await uploadElf(dwarf)).status).toBe(400);
    const first = await uploadElf();
    expect(first.status).toBe(200);
    expect(first.body.files).toEqual([
      { id: expect.any(String), kind: "elf", buildId: BUILD_ID, arch: "arm64", debugInfo: true },
    ]);
    // The same build ID replaces the stored file, even when it arrives without debug info.
    const again = await uploadElf(strippedLibrary);
    expect(again.body.files[0]).toMatchObject({ id: first.body.files[0].id, debugInfo: false });
    const files = (await call(`/api/apps/${created.id}/debug-files`)).body.files;
    expect(files).toEqual([expect.objectContaining({ kind: "elf", uuid: BUILD_ID, arch: "arm64", name: "libcheckout.so" })]);
  });

  it("requires the sourcemaps scope and access to the app", async () => {
    const make = async (scopes: string[], apps?: string[]) =>
      (
        await call("/api/access/tokens", {
          method: "POST",
          body: JSON.stringify({ name: "ci", scopes, ...(apps ? { appIds: apps } : {}) }),
        })
      ).body.secret as string;
    const reader = await make(["read"]);
    expect((await uploadMapping("1.0", "1", mapping, reader)).status).toBe(403);
    const ci = await make(["sourcemaps"], [created.id]);
    expect((await uploadMapping("1.0", "1", mapping, ci)).status).toBe(200);
    const other = (await call("/api/apps", { method: "POST", body: JSON.stringify({ name: "Other" }) })).body;
    const res = await app.request(`/api/apps/${other.id}/debug-files/r8?release=1.0&build=1`, {
      method: "PUT",
      headers: { authorization: `Bearer ${ci}` },
      body: mapping,
    });
    expect(res.status).toBe(404);
  });
});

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

describe("native grouping", () => {
  it("groups Apple crashes by the first app frame, ignoring system images and the UUID", async () => {
    const { topFrame } = await import("../src/fingerprint.ts");
    const stack = [
      "MetricKitCrash: EXC_CRASH (SIGABRT)",
      `  at libsystem_kernel.dylib + 0x7a1c {${SYSTEM}}`,
      `  at CoreFoundation + 0x1234 {${SYSTEM}}`,
      `  at Checkout + 0x4B4 {${ARM64}}`,
    ].join("\n");
    expect(topFrame(stack)).toBe("at Checkout + 0x4b4");
    expect(topFrame(`  at libsystem_kernel.dylib + 0x7a1c {${SYSTEM}}`)).toBe("at libsystem_kernel.dylib + 0x7a1c");
  });

  it("groups ELF crashes by the first app library frame, ignoring system libraries and the build ID", async () => {
    const { topFrame } = await import("../src/fingerprint.ts");
    const stack = [
      "AndroidNativeCrash: SIGABRT",
      `  at libc.so + 0x8e1c {${LIBC}} (abort+164)`,
      `  at libc++_shared.so + 0x1234 {${LIBC}}`,
      `  at libcheckout.so + 0x6A0 {${BUILD_ID}} (pay+20)`,
    ].join("\n");
    expect(topFrame(stack)).toBe("at libcheckout.so + 0x6a0");
    expect(topFrame(`  at libc.so + 0x8e1c {${LIBC}} (abort+164)`)).toBe("at libc.so + 0x8e1c");
  });
});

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
