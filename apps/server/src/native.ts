// @effect-diagnostics-next-line nodeBuiltinImport:off -- private modes and an atomic rename need node:fs.
import { mkdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { type DB, json as toJson, parse } from "./db.ts";
import { nowMillis, shortId } from "./util.ts";
import { describeToolchain, parseAtos, parseLlvm, type Resolved, run, semaphore, type Toolchain } from "./native-tools.ts";

export { parseMachO, isDsym, parseElf, parseR8 } from "./debug-file-formats.ts";
export { type Toolchain, resolveToolchain, describeToolchain, parseAtos, parseLlvm } from "./native-tools.ts";

/**
 * Native symbolication. Pulso keeps the stack an SDK sent and resolves it on read with the platform's
 * own tools: R8 `retrace` for obfuscated Android stacks, `llvm-symbolizer` or `atos` for Apple frames, and
 * `llvm-symbolizer` for ELF frames (Android NDK libraries) and Dart stacks of Flutter builds made with
 * `--split-debug-info`. A debug file only applies to the exact build it came from: an R8 mapping to one app
 * version and build number, a dSYM slice to one Mach-O UUID, an ELF file to one GNU build ID.
 */

// ───────── Apple frames ─────────

/**
 * One Apple frame as SDKs send it (protocol/README.md): the image name, the offset of the instruction
 * from the start of the image's __TEXT segment, and the image's Mach-O UUID.
 */
export const APPLE_FRAME =
  /^(\s*)at (.+?) \+ 0x([0-9a-fA-F]{1,16}) \{([0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12})\}\s*$/;

/**
 * One ELF frame as SDKs send it (protocol/README.md): the library name, the frame's address in the library
 * (`rel_pc` in an Android tombstone, already moved into the call instruction for return addresses), the
 * library's GNU build ID in hex and, optionally, the symbol the device resolved.
 */
export const ELF_FRAME = /^(\s*)at (.+?) \+ 0x([0-9a-fA-F]{1,16}) \{([0-9a-fA-F]{8,80})\}(?: \((.*)\))?\s*$/;

/** The build ID line of a Dart stack trace from a build with `--split-debug-info` (non-symbolic traces). */
const DART_BUILD_ID = /^build_id: '([0-9a-fA-F]{8,80})'\s*$/m;
/** A frame of that trace: `#00 abs <absolute address> virt <address in the snapshot> <symbol+offset>`. */
const DART_FRAME = /^(\s*)#(\d+)\s+abs\s+[0-9a-fA-F]+\s+virt\s+([0-9a-fA-F]{1,16})\b.*$/;

/** A Java or Kotlin frame, as `Throwable.printStackTrace` and Android ANR traces print it. */
const JVM_FRAME = /^\s*at [\w$.<>-]+\(.*\)\s*$/m;

// ───────── Symbolication ─────────

export type SymbolicationStatus =
  "symbolicated" | "partial" | "missing_debug_files" | "missing_build" | "toolchain_unavailable" | "failed";

export interface Symbolication {
  kind: "r8" | "dsym" | "elf";
  status: SymbolicationStatus;
  /** The resolved stack, or null when it could not be resolved and the original stack stands. */
  stack: string | null;
  /**
   * Images without an uploaded debug file: Apple images as "Name UUID", ELF libraries as "name build-id" and
   * Dart snapshots as "Dart build-id". System libraries never have one.
   */
  missing?: string[];
  /** Build an Android stack needs a mapping for. */
  release?: string | null;
  build?: string | null;
  /** Internal: a tool failed for part of the stack, so the answer is not cached. */
  retry?: boolean;
}

export interface NativeError {
  id: string;
  stack: string | null;
  platform: string | null;
  app_version: string | null;
  tags: Record<string, unknown> | null;
}

const sha256 = (data: Uint8Array | string) => Bun.CryptoHasher.hash("sha256", data, "hex");

/** Source paths are build machine paths; the file name is what developers recognize and it reveals less. */
const shortFile = (file: string) => file.split(/[/\\]/).pop() || file;

const describe = (r: Resolved) => `${r.fn}${r.file ? ` (${shortFile(r.file)}${r.line ? `:${r.line}` : ""})` : ""}`;

export const createSymbolicator = (
  db: DB,
  options: { toolchain: Toolchain; cacheDir?: string; timeoutMs?: number; concurrency?: number; now?: () => number },
) => {
  const { toolchain } = options;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const limit = semaphore(options.concurrency ?? 2);
  const now = options.now ?? nowMillis;
  // Stored files are written once per content hash for the tools to read: into PULSO_SYMBOL_CACHE_DIR when
  // set (a private directory, such as one on the data volume), otherwise a per-process temporary directory.
  const scratch = options.cacheDir ?? `${tmpdir()}/pulso-symbols-${process.pid}-${shortId().replace(/[^\w]/g, "")}`;
  const written = new Map<string, Promise<string>>();

  const q = {
    insert: db.prepare(
      `INSERT INTO debug_files (id, app_id, kind, key, name, release, build, uuid, arch, text_vmaddr, map_id, size, sha256, uploaded_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id, kind, key) DO UPDATE SET
         name = excluded.name, map_id = excluded.map_id, size = excluded.size, sha256 = excluded.sha256,
         uploaded_at = excluded.uploaded_at, payload = excluded.payload, text_vmaddr = excluded.text_vmaddr
       RETURNING id`,
    ),
    list: db.prepare(
      `SELECT id, kind, name, release, build, uuid, arch, map_id mapId, size, uploaded_at uploadedAt
       FROM debug_files WHERE app_id = ? ORDER BY uploaded_at DESC, rowid DESC LIMIT 500`,
    ),
    remove: db.prepare("DELETE FROM debug_files WHERE app_id = ? AND id = ? RETURNING kind, name, release, build, uuid, arch"),
    mapping: db.prepare("SELECT sha256, payload FROM debug_files WHERE app_id = ? AND kind = 'r8' AND release = ? AND build = ?"),
    dsym: db.prepare(
      "SELECT sha256, arch, text_vmaddr, payload FROM debug_files WHERE app_id = ? AND kind = 'dsym' AND uuid = ?",
    ),
    elf: db.prepare("SELECT sha256, payload FROM debug_files WHERE app_id = ? AND kind = 'elf' AND uuid = ?"),
    cached: db.prepare("SELECT result FROM symbolications WHERE app_id = ? AND error_id = ?"),
    cache: db.prepare("INSERT OR REPLACE INTO symbolications (app_id, error_id, result, created_at) VALUES (?, ?, ?, ?)"),
    invalidate: db.prepare("DELETE FROM symbolications WHERE app_id = ?"),
  };

  /** Writes a stored file once per content hash, readable only by the server's user. */
  const materialize = (sha: string, payload: Uint8Array) => {
    const path = `${scratch}/${sha}`;
    let pending = written.get(sha);
    if (!pending) {
      pending = (async () => {
        const file = Bun.file(path);
        // Write beside it and rename, so a tool never reads a half-written file.
        if (!(await file.exists()) || file.size !== payload.byteLength) {
          const partial = `${path}.${shortId().replace(/[^\w]/g, "")}.tmp`;
          await mkdir(scratch, { recursive: true, mode: 0o700 });
          await writeFile(partial, payload, { mode: 0o600 });
          await rename(partial, path);
        }
        return path;
      })();
      pending.catch(() => written.delete(sha));
      written.set(sha, pending);
    }
    return pending;
  };

  const save = (
    appId: string,
    file: {
      kind: "r8" | "dsym" | "elf";
      name: string;
      release?: string | null;
      build?: string | null;
      uuid?: string | null;
      arch?: string | null;
      textVmaddr?: bigint | null;
      mapId?: string | null;
      payload: Uint8Array;
    },
  ) => {
    const sha = sha256(file.payload);
    const row = q.insert.get(
      shortId(),
      appId,
      file.kind,
      // One mapping per exact Android build, one dSYM per Mach-O UUID, one ELF file per build ID: a new upload
      // replaces the old one. ELF files keep their build ID in the uuid column.
      file.kind === "r8" ? `${file.release}\n${file.build}` : (file.uuid ?? ""),
      file.name,
      file.release ?? null,
      file.build ?? null,
      file.uuid ?? null,
      file.arch ?? null,
      file.textVmaddr === null || file.textVmaddr === undefined ? null : file.textVmaddr.toString(),
      file.mapId ?? null,
      file.payload.byteLength,
      sha,
      now(),
      file.payload,
    ) as { id: string };
    q.invalidate.run(appId);
    return row.id;
  };

  const remove = (appId: string, id: string) => {
    const row = q.remove.get(appId, id) as Record<string, unknown> | undefined;
    if (row) q.invalidate.run(appId);
    return row ?? null;
  };

  const retrace = async (appId: string, e: NativeError): Promise<Symbolication> => {
    const release = e.app_version;
    const build = typeof e.tags?.build === "string" ? e.tags.build : null;
    const base = { kind: "r8" as const, release, build };
    if (!release || !build) return { ...base, status: "missing_build", stack: null };
    const row = q.mapping.get(appId, release, build) as { sha256: string; payload: Uint8Array } | undefined;
    if (!row) return { ...base, status: "missing_debug_files", stack: null };
    if (!toolchain.retrace) return { ...base, status: "toolchain_unavailable", stack: null };
    const mapping = await materialize(row.sha256, row.payload);
    try {
      // Without a stack trace file argument, retrace reads the trace from stdin.
      const out = await limit(() => run([...toolchain.retrace!, "--quiet", mapping], { timeoutMs, stdin: e.stack! }));
      return { ...base, status: "symbolicated", stack: out.replace(/\s+$/, "") };
    } catch {
      return { ...base, status: "failed", stack: null };
    }
  };

  const demangle = async (names: string[]) => {
    if (!toolchain.swiftDemangle || toolchain.symbolizer?.kind !== "llvm" || !names.some((n) => /^_?\$[sS]|^_T0/.test(n)))
      return names;
    try {
      const out = await limit(() => run([toolchain.swiftDemangle!, "--simplified", ...names], { timeoutMs }));
      const lines = out.split("\n");
      return names.map((n, i) => lines[i]?.trim() || n);
    } catch {
      return names;
    }
  };

  const apple = async (appId: string, e: NativeError): Promise<Symbolication> => {
    const lines = e.stack!.split("\n");
    type Frame = { line: number; indent: string; image: string; offset: bigint; uuid: string; adjust: boolean };
    const frames: Frame[] = [];
    let previous = -2;
    lines.forEach((text, line) => {
      const m = APPLE_FRAME.exec(text);
      if (!m) return;
      // Frames after the first of a stack are return addresses: look up the call instruction before them.
      frames.push({
        line,
        indent: m[1]!,
        image: m[2]!,
        offset: BigInt("0x" + m[3]!),
        uuid: m[4]!.toUpperCase(),
        adjust: previous === line - 1,
      });
      previous = line;
    });
    const byImage = new Map<string, Frame[]>();
    for (const f of frames) byImage.set(f.uuid, [...(byImage.get(f.uuid) ?? []), f]);
    const missing: string[] = [];
    const resolved = new Map<number, Resolved[]>();
    let failed = false;
    if (!toolchain.symbolizer) {
      const known = [...byImage.keys()].some((uuid) => q.dsym.get(appId, uuid));
      return { kind: "dsym", status: known ? "toolchain_unavailable" : "missing_debug_files", stack: null };
    }
    for (const [uuid, group] of byImage) {
      const row = q.dsym.get(appId, uuid) as
        { sha256: string; arch: string; text_vmaddr: string; payload: Uint8Array } | undefined;
      if (!row) {
        missing.push(`${group[0]!.image} ${uuid}`);
        continue;
      }
      const path = await materialize(row.sha256, row.payload);
      const base = BigInt(row.text_vmaddr);
      const addresses = group.map((f) => "0x" + (base + f.offset - (f.adjust && f.offset > 0n ? 1n : 0n)).toString(16));
      const command =
        toolchain.symbolizer.kind === "atos"
          ? [toolchain.symbolizer.command, "-i", "-o", path, "-arch", row.arch, "-l", "0x" + base.toString(16), ...addresses]
          : [toolchain.symbolizer.command, "--obj=" + path, "--output-style=JSON", "--inlining", "--demangle", ...addresses];
      try {
        const out = await limit(() => run(command, { timeoutMs }));
        const parsed = toolchain.symbolizer.kind === "atos" ? parseAtos(out, addresses.length) : parseLlvm(out, addresses.length);
        const names = await demangle(parsed.flatMap((p) => p?.map((r) => r.fn) ?? []));
        let n = 0;
        parsed.forEach((p, i) => {
          if (p)
            resolved.set(
              group[i]!.line,
              p.map((r) => ({ ...r, fn: names[n++] ?? r.fn })),
            );
        });
      } catch {
        failed = true;
      }
    }
    if (resolved.size === 0) return { kind: "dsym", status: failed ? "failed" : "missing_debug_files", stack: null, missing };
    const byLine = new Map(frames.map((f) => [f.line, f]));
    const out = lines.flatMap((text, i) => {
      const r = resolved.get(i);
      const f = byLine.get(i);
      if (!r || !f) return [text];
      const where = `${f.image} + 0x${f.offset.toString(16)}`;
      return r.map((x, j) => `${f.indent}at ${describe(x)} ${j < r.length - 1 ? "(inlined)" : `in ${where}`}`);
    });
    return {
      kind: "dsym",
      status: missing.length || failed || resolved.size < frames.length ? "partial" : "symbolicated",
      stack: out.join("\n"),
      missing,
      ...(failed ? { retry: true } : {}),
    };
  };

  /**
   * ELF frames and Dart frames, grouped by build ID, resolved with llvm-symbolizer on the uploaded ELF file.
   * ELF frame addresses come already adjusted from the unwinder; Dart frames are return addresses, so the
   * call instruction before each one is looked up.
   */
  const elf = async (appId: string, e: NativeError): Promise<Symbolication> => {
    const lines = e.stack!.split("\n");
    const dartBuildId = DART_BUILD_ID.exec(e.stack!)?.[1]?.toLowerCase() ?? null;
    type Frame = { line: number; indent: string; label: string; where: string; address: bigint; buildId: string; dart: boolean };
    const frames: Frame[] = [];
    lines.forEach((text, line) => {
      const native = ELF_FRAME.exec(text);
      if (native) {
        const offset = BigInt("0x" + native[3]!);
        frames.push({
          line,
          indent: native[1]!,
          label: native[2]!,
          where: `${native[2]!} + 0x${offset.toString(16)}`,
          address: offset,
          buildId: native[4]!.toLowerCase(),
          dart: false,
        });
        return;
      }
      const dart = dartBuildId ? DART_FRAME.exec(text) : null;
      if (dart) {
        const virt = BigInt("0x" + dart[3]!);
        frames.push({
          line,
          indent: dart[1]!,
          label: `#${dart[2]!}`,
          where: `virt 0x${virt.toString(16)}`,
          address: virt > 0n ? virt - 1n : virt,
          buildId: dartBuildId!,
          dart: true,
        });
      }
    });
    const byBuild = new Map<string, Frame[]>();
    for (const f of frames) byBuild.set(f.buildId, [...(byBuild.get(f.buildId) ?? []), f]);
    // atos reads only Mach-O files.
    if (toolchain.symbolizer?.kind !== "llvm") {
      const known = [...byBuild.keys()].some((id) => q.elf.get(appId, id));
      return { kind: "elf", status: known ? "toolchain_unavailable" : "missing_debug_files", stack: null };
    }
    const missing: string[] = [];
    const resolved = new Map<number, Resolved[]>();
    let failed = false;
    for (const [buildId, group] of byBuild) {
      const row = q.elf.get(appId, buildId) as { sha256: string; payload: Uint8Array } | undefined;
      if (!row) {
        missing.push(`${group[0]!.dart ? "Dart" : group[0]!.label} ${buildId}`);
        continue;
      }
      const path = await materialize(row.sha256, row.payload);
      const addresses = group.map((f) => "0x" + f.address.toString(16));
      const command = [
        toolchain.symbolizer.command,
        "--obj=" + path,
        "--output-style=JSON",
        "--inlining",
        "--demangle",
        ...addresses,
      ];
      try {
        const parsed = parseLlvm(await limit(() => run(command, { timeoutMs })), addresses.length);
        parsed.forEach((p, i) => {
          if (p) resolved.set(group[i]!.line, p);
        });
      } catch {
        failed = true;
      }
    }
    if (resolved.size === 0) return { kind: "elf", status: failed ? "failed" : "missing_debug_files", stack: null, missing };
    const byLine = new Map(frames.map((f) => [f.line, f]));
    const out = lines.flatMap((text, i) => {
      const r = resolved.get(i);
      const f = byLine.get(i);
      if (!r || !f) return [text];
      return r.map((x, j) =>
        f.dart
          ? `${f.indent}${f.label} ${describe(x)}${j < r.length - 1 ? " (inlined)" : ""}`
          : `${f.indent}at ${describe(x)} ${j < r.length - 1 ? "(inlined)" : `in ${f.where}`}`,
      );
    });
    return {
      kind: "elf",
      status: missing.length || failed || resolved.size < frames.length ? "partial" : "symbolicated",
      stack: out.join("\n"),
      missing,
      ...(failed ? { retry: true } : {}),
    };
  };

  /** Which native tool a stack needs, or null when it is not a native stack (JavaScript uses source maps). */
  const kindOf = (e: NativeError): "r8" | "dsym" | "elf" | null => {
    if (!e.stack) return null;
    const lines = e.stack.split("\n");
    if (lines.some((l) => APPLE_FRAME.test(l))) return "dsym";
    if (lines.some((l) => ELF_FRAME.test(l)) || (DART_BUILD_ID.test(e.stack) && lines.some((l) => DART_FRAME.test(l))))
      return "elf";
    if (e.platform?.toLowerCase() === "android" && JVM_FRAME.test(e.stack)) return "r8";
    return null;
  };

  const symbolicate = async (appId: string, e: NativeError): Promise<Symbolication | null> => {
    const kind = kindOf(e);
    if (!kind) return null;
    const hit = q.cached.get(appId, e.id) as { result: string } | undefined;
    if (hit) return parse<Symbolication>(hit.result);
    const result = kind === "r8" ? await retrace(appId, e) : kind === "dsym" ? await apple(appId, e) : await elf(appId, e);
    // Toolchain and timeout failures may be transient, so only lasting answers are cached.
    const { retry, ...answer } = result;
    if (!retry && result.status !== "failed" && result.status !== "toolchain_unavailable")
      q.cache.run(appId, e.id, toJson(answer), now());
    return answer;
  };

  return {
    save,
    remove,
    list: (appId: string) => q.list.all(appId),
    symbolicate,
    kindOf,
    toolchain: describeToolchain(toolchain),
  };
};

export type Symbolicator = ReturnType<typeof createSymbolicator>;
