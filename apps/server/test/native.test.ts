import { beforeEach, describe, expect, it } from "bun:test";
import { isDsym, parseAtos, parseElf, parseLlvm, parseMachO, parseR8 } from "../src/native.ts";
import {
  app,
  ARM64,
  BUILD_ID,
  call,
  created,
  dwarf,
  LIBC,
  library,
  mapping,
  setup,
  strippedLibrary,
  SYSTEM,
  uploadDsym,
  uploadElf,
  uploadMapping,
  X86_64,
} from "./helpers/native.ts";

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
