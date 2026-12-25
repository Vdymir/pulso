import { expect } from "bun:test";
import { tmpdir } from "node:os";
import { nowMillis, shortId } from "../../src/util.ts";
import { createApp } from "../../src/app.ts";
import { openDb } from "../../src/db.ts";
import { resolveToolchain, type Toolchain } from "../../src/native.ts";

// Fixtures come from the real toolchains; fixtures/native/generate.sh rebuilds them.
const fixture = (path: string) => Bun.file(new URL(`../fixtures/native/${path}`, import.meta.url));
export const mapping = await fixture("r8/mapping.txt").text();
export const obfuscated = await fixture("r8/trace.txt").text();
export const dwarf = await fixture("apple/Checkout.dwarf").bytes();
export const library = await fixture("elf/libcheckout.so").bytes();
export const strippedLibrary = await fixture("elf/libcheckout-stripped.so").bytes();

/**
 * Makes a new, empty folder for one test. A name taken from the clock is not enough: test runs that share the
 * machine's temporary folder can start in the same millisecond, and then one run deletes the other's files.
 */
export const tempDir = async (name: string) => {
  const dir = `${tmpdir()}/pulso-${name}-${shortId()}`;
  await Bun.$`mkdir -p ${dir}`.quiet();
  return dir;
};

export const ARM64 = "7240C87C-8BC8-3118-B7EA-C4EDE7C9382A";
export const X86_64 = "0ABCAD89-C1F5-3DA6-BA91-4C61921D5D4F";
export const SYSTEM = "0B1B2C3D-4E5F-4061-8293-A4B5C6D7E8F9";
// Offsets the fixture program printed for its own arm64 frames (dladdr base to return address).
export const appleStack = [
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
export const BUILD_ID = "dbfdf43ad8cb33430e9a822e9146121d2cce4a4f";
export const LIBC = "1b9fecf834d610f77e641f026ca7269b";
export const tombstoneStack = [
  `  at libcheckout.so + 0x604 {${BUILD_ID}} (charge+12)`,
  `  at libcheckout.so + 0x628 {${BUILD_ID}} (pay+20)`,
  `  at libcheckout.so + 0x664 {${BUILD_ID}} (checkout+40)`,
  `  at libc.so + 0x552cc {${LIBC}} (__libc_init+116)`,
].join("\n");
// A Dart stack from a Flutter build with --split-debug-info, with the fixture library standing in for the
// .symbols file: Dart frames carry return addresses, so each points just after its call.
export const dartStack = [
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

export const toolchain = resolveToolchain(process.env);
// atos reads only Mach-O files, so ELF and Dart symbolication needs llvm-symbolizer.
export const llvm = toolchain.symbolizer?.kind === "llvm";
// These tests start the real toolchains (a JVM for retrace, llvm-symbolizer). A cold CI runner can take
// longer than bun's 5 s default for the first call; the server gives each tool 20 s.
export const TOOLCHAIN_TEST_TIMEOUT_MS = 30_000;
export const ADMIN = "adm_test";
export let app: ReturnType<typeof createApp>;
export let created: { id: string; publicKey: string };

export const call = async (path: string, init: { method?: string; body?: RequestInit["body"]; token?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${init.token ?? ADMIN}` },
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
  return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
};

export const setup = async (tools?: Toolchain) => {
  app = createApp(openDb(":memory:"), {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.com",
    ...(tools ? { toolchain: tools } : {}),
  });
  created = (await call("/api/apps", { method: "POST", body: JSON.stringify({ name: "Native" }) })).body;
};

let n = 0;
export const crash = async (stack: string, ctx: Record<string, string>, type = "IllegalStateException") => {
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

export const uploadMapping = (release: string, build: string, body: string = mapping, token?: string) =>
  call(`/api/apps/${created.id}/debug-files/r8?release=${release}&build=${build}`, {
    method: "PUT",
    body,
    ...(token ? { token } : {}),
  });
export const uploadElf = (body: Uint8Array = library, name = "libcheckout.so") =>
  call(`/api/apps/${created.id}/debug-files/elf?name=${name}`, {
    method: "PUT",
    body: new Blob([body as Uint8Array<ArrayBuffer>]),
  });
export const uploadDsym = (body: Uint8Array = dwarf) =>
  call(`/api/apps/${created.id}/debug-files/dsym?name=Checkout`, {
    method: "PUT",
    body: new Blob([body as Uint8Array<ArrayBuffer>]),
  });
